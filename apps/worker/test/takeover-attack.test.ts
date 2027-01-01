// オーナーの引き継ぎ (docs/takeover.md) を壊しにいく: 割り込みの順、信用できない入力、前の版、時刻の境。
// 名前は架空のもの
import { TAKEOVER } from '@torisetsu/domain/household';
import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { count, dump, expectError, type Server } from './support/client.ts';
import { withdraw } from './support/email-change.ts';
import { agree, newCompletion, sendCompletion } from './support/handover.ts';
import { admit, emailOf, Person, SHARED } from './support/household.ts';
import { DAY, runDaily } from './support/reset.ts';
import {
  choose,
  hostRow,
  makeReady,
  newChoice,
  newNamedRemoval,
  newNamedRoster,
  newOffer,
  newTakeover,
  offer,
  sendChoice,
  sendOffer,
  sendTakeover,
  setUpFamily,
  takeoverOf,
} from './support/takeover.ts';

const REQUESTED = 'くらし台帳で、オーナーの引き継ぎの申し出がありました';
const NONE = { successor_id: null, takeover_id: null, takeover_at: null, takeover_ready_at: null };

type Family = Awaited<ReturnType<typeof setUpFamily>>;
type Action = () => Promise<Response>;
/** 要求は、申し出る前に作っておく。オーナーの端末が一覧を読むと、取りやめになるため */
type Prepare = (family: Family) => Promise<Action>;

/**
 * `matching` の文を含む batch の直前に、1 度だけ割り込む。`support/interrupt.ts` と違い、
 * 割り込んだ操作が同じ文を流しても、繰り返さない
 */
function interrupt(server: Server, matching: RegExp, action: Action) {
  const { DB } = server.env;
  const marked = new WeakSet<object>();
  let fired = false;
  let done: { status: number; dump: string } | undefined;
  server.env.DB = {
    prepare: (query: string) => {
      const statement = DB.prepare(query);
      if (!matching.test(query)) return statement;
      return {
        bind: (...values: unknown[]) => {
          const bound = statement.bind(...values);
          marked.add(bound);
          return bound;
        },
      };
    },
    batch: async (statements: D1PreparedStatement[]) => {
      if (!fired && statements.some((statement) => marked.has(statement))) {
        fired = true;
        const { status } = await action();
        done = { status, dump: await dump() };
      }
      return DB.batch(statements);
    },
  } as unknown as D1Database;
  return () => {
    server.env.DB = DB;
    if (!done) throw new Error('not interrupted');
    return done;
  };
}

/** オーナーはちょうど 1 人で、いまも入っている。入っている人は、いまの版の鍵の包みを持っている */
async function expectSound(vault: string) {
  const { manager_id: manager } = await hostRow(vault);
  expect(manager).not.toBeNull();
  expect(
    await count(
      'household_members',
      `vault_id = '${vault}' AND account_id = '${String(manager)}' AND ended_at IS NULL`,
    ),
  ).toBe(1);
  expect(
    await count(
      'household_members AS m',
      `m.vault_id = '${vault}' AND m.ended_at IS NULL AND NOT EXISTS (SELECT 1 FROM vault_key_wraps AS w WHERE w.vault_id = m.vault_id AND w.holder_id = m.account_id AND w.holder_kind IN ('shared', 'member') AND w.key_version = (SELECT key_version FROM vaults WHERE id = m.vault_id))`,
    ),
  ).toBe(0);
}

const EVENTS = /insert into "household_events"/i;
const MESSAGES = /insert into "household_handovers"/i;
const HOSTS = /update "households" set/i;

const cancelChoice: Prepare = async ({ owner, everyone }) => {
  const body = await newChoice(owner, everyone);
  return () => sendChoice(owner, body);
};
const chooseOther: Prepare = async ({ owner, everyone, others }) => {
  const body = await newChoice(owner, everyone, others[0]);
  return () => sendChoice(owner, body);
};
const lowerHeir: Prepare = async ({ owner, heir }) => {
  const body = await owner.newRole(heir, 'view');
  return () => owner.sendRole(heir, body);
};
const removeHeir: Prepare = async ({ owner, heir, others }) => {
  const body = await newNamedRemoval(owner, [owner, ...others], [heir]);
  return () => owner.sendRemoval(body);
};
const removeOther: Prepare = async ({ owner, heir, others }) => {
  const [staying, gone] = others as [Person, Person];
  const body = await newNamedRemoval(owner, [owner, heir, staying], [gone], heir);
  return () => owner.sendRemoval(body);
};
const heirLeaves: Prepare = async ({ heir }) => {
  const body = await heir.newLeave();
  return () => heir.leave(body);
};
const handOverToOther: Prepare = async ({ owner, others, everyone }) => {
  const other = others[0] as Person;
  const body = await newCompletion(owner, other, await agree(owner, other), everyone);
  return () => sendCompletion(owner, body);
};

describe('替える直前に、ほかの操作が割り込む', () => {
  it.each([
    ['オーナーが取り消す', cancelChoice, 404],
    ['オーナーが選び直す', chooseOther, 404],
    ['オーナーが選ばれた人を下げる', lowerHeir, 403],
    ['オーナーが選ばれた人を外す', removeHeir, 404],
    ['オーナーがほかの人を外して、鍵を入れ替える', removeOther, 404],
    ['選ばれた人が、別の端末で抜ける', heirLeaves, 404],
    ['オーナーがほかの人に譲る', handOverToOther, 404],
  ])('%s: 断って、1 行も書かない', async (_, prepare, status) => {
    const family = await setUpFamily(4);
    const { server, owner, heir } = family;
    const action = await prepare(family);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    const settle = interrupt(server, MESSAGES, action);
    const response = await sendTakeover(heir, takeover);
    const inner = settle();
    expect(inner.status).toBe(204);
    expect(response.status).toBe(status);
    expect(await dump()).toBe(inner.dump);
    await expectSound(owner.vault);
    // オーナーのいない伝言は、引き継ぎの分が 1 つもない
    expect(await count('household_handovers', 'roster IS NOT NULL')).toBe(0);
  });

  it('人が増えたら、断る', async () => {
    const family = await setUpFamily(3);
    const { sent, server, owner, heir, everyone } = family;
    const late = await Person.register(server, sent, 7);
    const invite = await owner.invite();
    await late.join(invite);
    const approval = await owner.newApproval(invite.id);
    const roster = await newNamedRoster(owner, [...everyone, late], heir);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    const settle = interrupt(server, MESSAGES, () =>
      owner.sendApproval(invite.id, { ...approval, roster }),
    );
    const response = await sendTakeover(heir, takeover);
    const inner = settle();
    expect([inner.status, response.status]).toEqual([204, 404]);
    expect(await dump()).toBe(inner.dump);
    await expectSound(owner.vault);
  });

  it('オーナーのアカウントが片付けで消えたら、人の並びが変わるので断り、作り直せば替えられる', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    await env.DB.prepare("UPDATE accounts SET detached_at = 1, detached_by = 'reset' WHERE id = ?")
      .bind(owner.id)
      .run();
    const settle = interrupt(server, MESSAGES, async () => {
      await runDaily(server);
      return new Response(null, { status: 204 });
    });
    await expectError(await sendTakeover(heir, takeover), 409, 'household_changed');
    expect(await dump()).toBe(settle().dump);
    expect((await sendTakeover(heir, await newTakeover(heir, id))).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject({ manager_id: heir.id, ...NONE });
    await expectSound(owner.vault);
  });
});

describe('申し出る直前に、ほかの操作が割り込む', () => {
  it.each([
    ['オーナーが取り消す', cancelChoice, 403],
    ['オーナーが選び直す', chooseOther, 403],
    ['オーナーが選ばれた人を下げる', lowerHeir, 403],
    ['オーナーが選ばれた人を外す', removeHeir, 404],
    ['オーナーがほかの人を外して、鍵を入れ替える', removeOther, 409],
    ['選ばれた人が、別の端末で抜ける', heirLeaves, 404],
    ['オーナーがほかの人に譲る', handOverToOther, 403],
  ])('%s: 断って、知らせもメールも残さない', async (_, prepare, status) => {
    const family = await setUpFamily(4);
    const { sent, server, owner, heir } = family;
    const action = await prepare(family);
    const body = await newOffer(heir);
    const settle = interrupt(server, EVENTS, action);
    const response = await sendOffer(heir, body);
    const inner = settle();
    expect(inner.status).toBe(204);
    expect(response.status).toBe(status);
    expect(await dump()).toBe(inner.dump);
    expect(sent.filter(({ body: mail }) => mail.subject === REQUESTED)).toHaveLength(0);
    await expectSound(owner.vault);
  });
});

describe('オーナーの操作の直前に、替わる', () => {
  it.each([
    ['取り消す', cancelChoice, HOSTS],
    ['選び直す', chooseOther, HOSTS],
    ['新しいオーナーを下げる', lowerHeir, EVENTS],
    ['新しいオーナーを外す', removeHeir, EVENTS],
    ['ほかの人を外す', removeOther, EVENTS],
    ['ほかの人に譲る', handOverToOther, MESSAGES],
  ])('前のオーナーが%s: 断って、1 行も書かない', async (_, prepare, statement) => {
    const family = await setUpFamily(4);
    const { server, owner, heir } = family;
    const action = await prepare(family);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    const settle = interrupt(server, statement, () => sendTakeover(heir, takeover));
    const response = await action();
    const inner = settle();
    expect(inner.status).toBe(204);
    expect([403, 409]).toContain(response.status);
    expect(await dump()).toBe(inner.dump);
    expect((await hostRow(owner.vault)).manager_id).toBe(heir.id);
    await expectSound(owner.vault);
  });

  it('選ぶ直前に、その人が抜けたら断る', async () => {
    const family = await setUpFamily(3);
    const { server, owner, others, everyone } = family;
    const other = others[0] as Person;
    const leave = await other.newLeave();
    const choice = await newChoice(owner, everyone, other);
    const settle = interrupt(server, HOSTS, () => other.leave(leave));
    const response = await sendChoice(owner, choice);
    const inner = settle();
    expect([inner.status, response.status]).toEqual([204, 409]);
    expect(await dump()).toBe(inner.dump);
  });
});

describe('信用できない入力', () => {
  it('知らない項目、JSON の path に効く ID、形の違う保管庫の ID は、何も書かない', async () => {
    const { server, owner, heir, everyone } = await setUpFamily(3);
    const choice = await newChoice(owner, everyone, heir);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    const again = await newOffer(heir);
    const before = await dump();
    const evil = ['$.a', 'a"b', "x' OR '1'='1", '__proto__', `${heir.id}.seals`, ''];
    const [first, ...rest] = takeover.messages;
    const bad: [Action, unknown][] = [];
    for (const value of evil) {
      bad.push(
        [
          () =>
            sendTakeover(heir, {
              ...takeover,
              messages: [{ ...first, accountId: value }, ...rest],
            }),
          value,
        ],
        [() => sendTakeover(heir, { ...takeover, id: value }), value],
        [() => sendOffer(heir, { ...again, id: value }), value],
        [
          () =>
            sendChoice(owner, {
              ...choice,
              accountId: value,
              roster: { ...choice.roster, successor: value },
            }),
          value,
        ],
      );
    }
    bad.push(
      [() => sendChoice(owner, { ...choice, managerId: heir.id }), 'choice'],
      [() => sendChoice(owner, { ...choice, accountId: null }), 'mismatch'],
      [() => sendOffer(heir, { ...again, readyAt: 0 }), 'offer'],
      [() => sendTakeover(heir, { ...takeover, accountId: owner.id }), 'takeover'],
      [() => sendTakeover(heir, { ...takeover, messages: [first, first, ...rest] }), 'twice'],
      [() => sendTakeover(heir, { ...takeover, term: 1 }), 'term'],
      [() => sendTakeover(heir, null), 'null'],
    );
    for (const [send, label] of bad) {
      expect([label, (await send()).status]).toEqual([label, 400]);
    }
    for (const vault of ['..%2F..', `${owner.vault}'`, '%24.a']) {
      expect((await sendTakeover(heir, takeover, vault)).status).toBe(404);
      expect((await sendOffer(heir, again, vault)).status).toBe(404);
      expect((await sendChoice(owner, choice, vault)).status).toBe(404);
    }
    expect(await dump()).toBe(before);
  });

  it('大きすぎる本文は、読まずに断る', async () => {
    const { owner, heir } = await setUpFamily(3);
    const before = await dump();
    const padding = (bytes: number) => ({ padding: 'x'.repeat(bytes) });
    // 選ぶ要求は、名簿を添えるので、大きめの上限
    expect((await sendChoice(owner, padding(39 * 1024))).status).toBe(400);
    expect((await sendChoice(owner, padding(41 * 1024))).status).toBe(413);
    expect((await sendOffer(heir, padding(9 * 1024))).status).toBe(413);
    expect((await sendTakeover(heir, padding(9 * 1024))).status).toBe(413);
    expect(await dump()).toBe(before);
  });

  it('8 人で名前が長くても、端末の作る要求は、本文の上限に収まる', async () => {
    const { server, owner, heir, others, everyone } = await setUpFamily(8);
    for (const [index, person] of everyone.entries()) {
      person.name = `${'架空の長い名前'.repeat(6)}${String(index)}`;
    }
    const choice = await newChoice(owner, everyone, heir);
    expect((await sendChoice(owner, choice)).status).toBe(204);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    expect(new TextEncoder().encode(JSON.stringify(takeover)).length).toBeLessThan(8 * 1024);
    expect((await sendTakeover(heir, takeover)).status).toBe(204);
    expect(await count('household_handovers')).toBe(1 + others.length + 1);
    await expectSound(owner.vault);
  });

  it('ほかの保管庫の申し出の ID では、替えられない', async () => {
    const { sent, server, owner, heir } = await setUpFamily(3);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    // 同じ人が、別の保管庫のあとも頼まれている
    const second = await Person.register(server, sent, 8);
    await second.create();
    const first = heir.vault;
    await admit(second, heir);
    await choose(second, [second, heir], heir);
    const otherId = await offer(heir);
    await makeReady(second.vault, server.time);
    const takeover = await newTakeover(heir, otherId);
    const before = await dump();
    expect((await sendTakeover(heir, { ...takeover, id })).status).toBe(404);
    expect((await sendTakeover(heir, takeover, first)).status).not.toBe(204);
    expect(await dump()).toBe(before);
    expect((await sendTakeover(heir, takeover)).status).toBe(204);
    expect((await hostRow(first)).manager_id).toBe(owner.id);
    expect((await hostRow(second.vault)).manager_id).toBe(heir.id);
  });

  it('オーナーでない人は、包み直しに名簿を添えて、自分を選べない', async () => {
    const { owner, heir, others, everyone } = await setUpFamily(3);
    const other = others[0] as Person;
    const roster = await newNamedRoster(owner, everyone, other);
    const rewrap = await other.newRewrap();
    const before = await dump();
    expect((await other.rewrap({ ...rewrap, roster })).status).toBe(403);
    expect(await dump()).toBe(before);
    expect((await hostRow(owner.vault)).successor_id).toBe(heir.id);
  });

  it('無効にしたアカウントは、選べず、申し出られず、替えられない', async () => {
    const { server, owner, heir, everyone } = await setUpFamily(3);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    const again = await newOffer(heir);
    await env.DB.prepare('UPDATE households SET successor_id = NULL, takeover_id = NULL').run();
    const choice = await newChoice(owner, everyone, heir);
    await env.DB.prepare('UPDATE accounts SET disabled_at = ?2 WHERE id = ?1')
      .bind(heir.id, server.time)
      .run();
    const before = await dump();
    expect((await sendChoice(owner, choice)).status).toBe(409);
    expect((await sendOffer(heir, again)).ok).toBe(false);
    expect((await sendTakeover(heir, takeover)).ok).toBe(false);
    expect(await dump()).toBe(before);
  });

  it('退会した選ばれた人は申し出られず、退会したオーナーには、申し出のメールが届く', async () => {
    const { sent, server, owner, heir } = await setUpFamily(3);
    const body = await newOffer(heir);
    expect((await withdraw(owner.browser, owner.account)).status).toBe(204);
    expect((await sendOffer(heir, body)).status).toBe(204);
    const mail = sent.filter((one) => one.body.subject === REQUESTED);
    expect(mail.map(({ to }) => to)).toEqual([emailOf(0)]);
    expect((await hostRow(owner.vault)).takeover_ready_at).toBe(server.time + TAKEOVER.wait);

    const takeover = await newTakeover(heir, body.id);
    await makeReady(owner.vault, server.time);
    expect((await withdraw(heir.browser, heir.account)).status).toBe(204);
    const before = await dump();
    expect((await sendTakeover(heir, takeover)).ok).toBe(false);
    expect((await sendOffer(heir, body)).ok).toBe(false);
    expect(await dump()).toBe(before);
  });
});

/** メールを送っている間に割り込む */
function duringMail(action: () => Promise<unknown>) {
  const subjects: string[] = [];
  let fired = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const { subject } = await new Request(input, init).json<{ subject: string }>();
    subjects.push(subject);
    if (!fired && subject === REQUESTED) {
      fired = true;
      await action();
    }
    return Response.json({ id: 'mail' });
  });
  return subjects;
}

describe('送っている間に、状態が変わる', () => {
  it('オーナーが開いたら、送れた後も、日数は始まらない', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    const body = await newOffer(heir);
    duringMail(() => owner.browser.get(SHARED));
    expect((await sendOffer(heir, body)).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject({
      successor_id: heir.id,
      takeover_id: null,
      takeover_at: server.time,
      takeover_ready_at: null,
    });
    expect(await count('notices')).toBe(0);
  });

  it('選び直して、別の人が申し出ても、前の知らせは、新しい申し出の日数を変えない', async () => {
    const { server, owner, heir, others, everyone } = await setUpFamily(3);
    const other = others[0] as Person;
    const choice = await newChoice(owner, everyone, other);
    const first = await newOffer(heir);
    const second = await newOffer(other);
    const start = server.time;
    duringMail(async () => {
      expect((await sendChoice(owner, choice)).status).toBe(204);
      server.time += DAY;
      // 2 通めは送れない
      vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('down')));
      expect((await sendOffer(other, second)).status).toBe(204);
    });
    expect((await sendOffer(heir, first)).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject({
      successor_id: other.id,
      takeover_id: second.id,
      takeover_at: start + DAY,
      takeover_ready_at: null,
    });
    expect(await count('notices')).toBe(1);
  });

  it('送り直しが先に届いたら、遅れて返った 1 通目は、日数を延ばさない', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    const body = await newOffer(heir);
    const start = server.time;
    const subjects = duringMail(async () => {
      server.time += DAY;
      await runDaily(server);
      server.time += DAY;
    });
    expect((await sendOffer(heir, body)).status).toBe(204);
    expect(subjects.filter((subject) => subject === REQUESTED)).toHaveLength(2);
    expect((await hostRow(owner.vault)).takeover_ready_at).toBe(start + DAY + TAKEOVER.wait);
  });

  it('オーナーのアカウントが片付けで消えたら、30 日ではなく 7 日のまま', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    const body = await newOffer(heir);
    duringMail(async () => {
      await env.DB.prepare(
        "UPDATE accounts SET detached_at = 1, detached_by = 'reset' WHERE id = ?",
      )
        .bind(owner.id)
        .run();
      await runDaily(server);
    });
    expect((await sendOffer(heir, body)).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject({
      manager_id: null,
      takeover_id: body.id,
      takeover_ready_at: server.time + TAKEOVER.waitWithoutOwner,
    });
  });
});

describe('メールの送り直しの印', () => {
  const settings = { APP_ENV: 'development', RESEND_API_KEY: 'k', EMAIL_SENDER: 's@example.com' };
  const keysOf = (sent: Awaited<ReturnType<typeof setUpFamily>>['sent'], subject: string) =>
    sent
      .filter(({ body }) => body.subject === subject)
      .map(({ headers }) => headers.get('Idempotency-Key'));

  it('別の保管庫で同じ申し出の ID を使っても、送り直しと取り違えさせない', async () => {
    const { sent, server, owner, heir } = await setUpFamily(3, settings);
    const body = await newOffer(heir);
    expect((await sendOffer(heir, body)).status).toBe(204);
    await owner.browser.get(SHARED);
    await owner.create();
    await admit(owner, heir);
    await choose(owner, [owner, heir], heir);
    server.time += 1;
    expect((await sendOffer(heir, { ...(await newOffer(heir)), id: body.id })).status).toBe(204);
    const keys = keysOf(sent, REQUESTED);
    expect(keys).toHaveLength(2);
    expect(keys).not.toContain(null);
    expect(new Set(keys).size).toBe(2);
  });

  it('送れたか分からない知らせは、日が変わっても、同じ印で送り直す', async () => {
    const { server, owner, heir } = await setUpFamily(3, settings);
    const keys: (string | null)[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const { subject } = await request.json<{ subject: string }>();
      if (subject === REQUESTED) keys.push(request.headers.get('Idempotency-Key'));
      return new Response(null, { status: keys.length > 1 ? 200 : 500 });
    });
    await offer(heir);
    await runDaily(server, server.time + DAY);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBeNull();
    expect(keys[1]).toBe(keys[0]);
    expect((await hostRow(owner.vault)).takeover_ready_at).not.toBeNull();
  });
});

describe('時刻の境', () => {
  const failMail = () =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('down')));

  it('送れないまま 7 日ちょうどになったら、送り直さず、次を申し出られる', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    failMail();
    await offer(heir);
    const start = server.time;
    const subjects = duringMail(() => Promise.resolve());
    await runDaily(server, start + TAKEOVER.noticeWithin);
    expect(subjects).not.toContain(REQUESTED);
    expect(await hostRow(owner.vault)).toMatchObject({ ...NONE, successor_id: heir.id });
    await env.DB.prepare('UPDATE sessions SET expires_at = expires_at + 1e12').run();
    await offer(heir);
    expect(subjects).toContain(REQUESTED);
  });

  it('送れないまま 7 日ちょうどになったら、片付けの前でも、次を申し出られる', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    failMail();
    await offer(heir);
    const again = await newOffer(heir);
    server.time += TAKEOVER.noticeWithin - 1;
    await env.DB.prepare('UPDATE sessions SET expires_at = expires_at + 1e12').run();
    expect((await sendOffer(heir, again)).status).toBe(409);
    server.time += 1;
    expect((await sendOffer(heir, again)).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject({ takeover_id: again.id });
  });

  it('期限が切れて、片付けの前の申し出は、オーナーが開いても 1 行も書かない', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    await offer(heir);
    await makeReady(owner.vault, server.time - TAKEOVER.lifetime);
    const before = await dump();
    expect((await owner.browser.get(SHARED)).status).toBe(200);
    expect(await dump()).toBe(before);
    await makeReady(owner.vault, server.time - TAKEOVER.lifetime + 1);
    expect((await owner.browser.get(SHARED)).status).toBe(200);
    expect((await hostRow(owner.vault)).takeover_id).toBeNull();
  });

  it('同じ回の片付けで、オーナーと選ばれた人が消えると、オーナーも選んだ人もいない', async () => {
    const { server, owner, heir, others } = await setUpFamily(3);
    await offer(heir);
    await env.DB.prepare(
      "UPDATE accounts SET detached_at = 1, detached_by = 'reset' WHERE id IN (?, ?)",
    )
      .bind(owner.id, heir.id)
      .run();
    await runDaily(server);
    expect(await hostRow(owner.vault)).toMatchObject({ manager_id: null, ...NONE });
    const other = others[0] as Person;
    expect((await other.browser.post(takeoverOf(owner.vault), await newOffer(other))).status).toBe(
      403,
    );
  });
});

describe('前の版との共存', () => {
  it('0025 より前に置いた保管庫と伝言が、そのまま読める', async () => {
    const family = await setUpFamily(3);
    const { owner, others, everyone } = family;
    await choose(owner, everyone);
    const other = others[0] as Person;
    const completion = await newCompletion(owner, other, await agree(owner, other), everyone);
    expect((await sendCompletion(owner, completion)).status).toBe(204);
    // 0025 の前の形に戻して、もう一度流す
    const added = {
      households: ['successor_id', 'takeover_id', 'takeover_at', 'takeover_ready_at'],
      household_handovers: ['roster', 'key_wrap'],
    };
    await env.DB.batch([
      ...Object.entries(added).flatMap(([table, columns]) =>
        columns.map((column) => env.DB.prepare(`ALTER TABLE ${table} DROP COLUMN ${column}`)),
      ),
      env.DB.prepare("DELETE FROM d1_migrations WHERE name LIKE '0025%'"),
    ]);
    await applyD1Migrations(env.DB, env.MIGRATIONS);
    for (const person of everyone) {
      const shared = await person.shared(owner.vault);
      expect(shared).toMatchObject({ successor: null, takeover: null, managerId: other.id });
      expect(shared.handoverMessages.map(({ takeover }) => takeover)).toEqual([null]);
    }
  });

  it('前のコードが並べた列だけで保管庫を書いても、新しいコードが読める', async () => {
    await reset();
    await applyD1Migrations(
      env.DB,
      env.MIGRATIONS.filter(({ name }) => name < '0025'),
    );
    const write = () =>
      env.DB.batch([
        env.DB.prepare("INSERT INTO vaults VALUES ('v', 'household', 1, 0, NULL, 0)"),
        env.DB.prepare(
          "INSERT INTO households (vault_id, manager_id, term, name, name_key_version, name_version, created_at) VALUES ('v', 'a', 1, 'n', 1, 1, 0)",
        ),
        env.DB.prepare(
          "INSERT INTO household_handovers (vault_id, account_id, term, request_id, manager_id, key_version, content) VALUES ('v', 'a', 2, 'r', 'a', 1, 'c')",
        ),
      ]);
    await write();
    await applyD1Migrations(env.DB, env.MIGRATIONS);
    expect(await count('households', 'successor_id IS NULL AND takeover_at IS NULL')).toBe(1);
    expect(await count('household_handovers', 'roster IS NULL AND key_wrap IS NULL')).toBe(1);
  });
});
