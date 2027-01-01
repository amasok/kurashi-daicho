// オーナーを譲る API を壊しにいく。docs/stage-5.md の「オーナーを譲る」。名前は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { count, expectError } from './support/client.ts';
import {
  accept,
  agree,
  ask,
  cancel,
  handOver,
  handoverOf,
  newCompletion,
  noteOwner,
  sendCompletion,
} from './support/handover.ts';
import { admit, directInvitesOf, invitesOf, type Person, setUp } from './support/household.ts';
import { meteredD1 } from './support/metered.ts';
import { DAY } from './support/reset.ts';

/** オーナー、引き受ける人、ほかの編集できる人、部外者 */
async function family(overrides: Parameters<typeof setUp>[1] = {}) {
  const { server, sent, owner, guest: heir, others } = await setUp(4, overrides);
  const [other, outsider] = others as [Person, Person];
  await owner.create();
  await admit(owner, heir);
  await admit(owner, other);
  outsider.vault = owner.vault;
  return { server, sent, owner, heir, other, outsider, everyone: [owner, heir, other] };
}

type Family = Awaited<ReturnType<typeof family>>;

async function settle(...people: readonly Person[]) {
  for (const person of people) {
    expect((await person.rewrap(await noteOwner(person))).status).toBe(204);
  }
}

const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();

/** 譲ることに関わる行のすべて */
async function dump(): Promise<string> {
  const tables = [
    'households',
    'household_members',
    'household_handovers',
    'household_events',
    'household_invites',
    'household_direct_invites',
    'household_counts',
  ];
  const rows = await Promise.all(
    tables.map((table) => env.DB.prepare(`SELECT * FROM ${table}`).all()),
  );
  return JSON.stringify(rows.map(({ results }) => results));
}

const stateOf = async (vault: string) =>
  env.DB.prepare('SELECT manager_id, term, handover_id FROM households WHERE vault_id = ?')
    .bind(vault)
    .first<{ manager_id: string; term: number; handover_id: string | null }>();

/** オーナーは 1 人で、その人は、いまも編集できるメンバー */
async function expectOneOwner(vault: string) {
  const found = await stateOf(vault);
  const manager = await env.DB.prepare(
    'SELECT role, ended_at FROM household_members WHERE vault_id = ? AND account_id = ?',
  )
    .bind(vault, found?.manager_id)
    .first();
  expect(manager).toEqual({ role: 'edit', ended_at: null });
}

/** 4 つの API を、1 人が順に呼ぶ */
const calls = (person: Person, id: string, to: string, body: object) => [
  () => person.browser.post(handoverOf(person.vault), { id: crypto.randomUUID(), accountId: to }),
  () => cancel(person, id),
  () => accept(person, id),
  () => sendCompletion(person, { ...body, authKey: person.authKey }),
];

describe('使えない人', () => {
  it.each<[string, string]>([
    ['無効にした', 'disabled_at = 1'],
    ['退会した', "detached_at = 1798000000000, detached_by = 'withdrawal'"],
    ['作り直した', "detached_at = 1798000000000, detached_by = 'reset'"],
    ['付け戻しで切り離した', "detached_at = 1798000000000, detached_by = 'restore'"],
  ])('%sオーナーと相手は、4 つのどれも呼べず、何も変わらない', async (_, change) => {
    const { owner, heir, everyone } = await family();
    const id = await agree(owner, heir);
    const body = await newCompletion(owner, heir, id, everyone);
    await run(`UPDATE accounts SET ${change} WHERE id IN (?, ?)`, owner.id, heir.id);
    const before = await dump();
    for (const person of [owner, heir]) {
      for (const call of calls(person, id, heir.id, body)) {
        expect([401, 403]).toContain((await call()).status);
      }
    }
    expect(await dump()).toBe(before);
  });

  it.each(['disabled_at = 1', "detached_at = 1, detached_by = 'reset'"])(
    '相手が引き受けた後に使えなくなったら (%s)、頼むことも替えることもできない',
    async (change) => {
      const { owner, heir, everyone } = await family();
      const id = await agree(owner, heir);
      const body = await newCompletion(owner, heir, id, everyone);
      await run(`UPDATE accounts SET ${change} WHERE id = ?`, heir.id);
      const before = await dump();
      await expectError(await sendCompletion(owner, body), 409, 'household_changed');
      expect(await dump()).toBe(before);
      expect((await cancel(owner, id)).status).toBe(204);
      await expectError(await ask(owner, heir), 409, 'household_changed');
    },
  );

  it('部外者・抜けた人・見るだけの人・頼まれていない人の要求は、1 行も書かない', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { owner, heir, other, outsider, everyone } = await family({ DB });
    await owner.setRole(other, 'view');
    const id = await agree(owner, heir);
    const body = await newCompletion(owner, heir, id, everyone);
    const before = written();
    for (const person of [other, outsider]) {
      for (const call of calls(person, id, heir.id, body)) {
        expect([403, 404]).toContain((await call()).status);
      }
    }
    // 引き受ける人は、頼むことも替えることもできない
    await expectError(await ask(heir, other), 403, 'forbidden');
    await expectError(
      await sendCompletion(heir, { ...body, authKey: heir.authKey }),
      403,
      'forbidden',
    );
    // オーナーは、自分の頼みを引き受けられない
    await expectError(await accept(owner, id), 404, 'not_found');
    expect(written()).toBe(before);

    expect((await other.leave(await other.newLeave())).status).toBe(204);
    const after = written();
    for (const call of calls(other, id, heir.id, body)) {
      expect([403, 404]).toContain((await call()).status);
    }
    expect(written()).toBe(after);
  });

  it('1 人の保管庫の頼みの ID は、ほかの保管庫では使えない', async () => {
    const { server, owner, heir, other, everyone } = await family();
    const first = owner.vault;
    const id = await agree(owner, heir);
    const body = await newCompletion(owner, heir, id, everyone);
    server.time += 1;
    await other.create();
    await admit(other, heir);
    const before = await dump();
    await expectError(await accept(heir, id), 404, 'not_found');
    await expectError(await cancel(heir, id, other.vault), 404, 'not_found');
    await expectError(
      await sendCompletion(other, { ...body, authKey: other.authKey }),
      404,
      'not_found',
    );
    await expectError(await sendCompletion(owner, body, other.vault), 404, 'not_found');
    expect(await dump()).toBe(before);
    heir.vault = first;
    expect((await heir.shared()).handover).toMatchObject({ id });
  });

  it('形の違う要求は、何も書かずに断る', async () => {
    const { owner, heir, everyone } = await family();
    const id = await agree(owner, heir);
    const body = await newCompletion(owner, heir, id, everyone);
    const [first] = body.messages;
    const before = await dump();
    const bad: unknown[] = [
      { ...body, term: 2.5 },
      { ...body, term: 2 ** 53 },
      { ...body, keyVersion: 0 },
      { ...body, messages: [first] },
      {
        ...body,
        messages: Array.from({ length: 9 }, () => ({ ...first, accountId: crypto.randomUUID() })),
      },
      { ...body, messages: [{ ...first, content: 'A'.repeat(4000) }, ...body.messages.slice(1)] },
      { ...body, accountId: "' OR 1=1 --" },
      { ...body, extra: true },
      { ...body, event: undefined },
    ];
    for (const sent of bad) {
      await expectError(await sendCompletion(owner, sent), 400, 'invalid_request');
    }
    await expectError(await ask(owner, heir, "x' --"), 400, 'invalid_request');
    expect(await dump()).toBe(before);
  });
});

describe('期限と送り直し', () => {
  it('期限の 1 つ手前までは使え、ちょうどからは使えない', async () => {
    const { server, owner, heir, everyone } = await family();
    const id = crypto.randomUUID();
    expect((await ask(owner, heir, id)).status).toBe(204);
    expect((await owner.shared()).handover?.expiresAt).toBe(server.time + 7 * DAY);
    const expiresAt = (at: number) => run('UPDATE households SET handover_expires_at = ?', at);
    await expiresAt(server.time + 1);
    expect((await accept(heir, id)).status).toBe(204);
    const body = await newCompletion(owner, heir, id, everyone);
    await expiresAt(server.time);
    const before = await dump();
    await expectError(await sendCompletion(owner, body), 404, 'not_found');
    await expectError(await accept(heir, id), 404, 'not_found');
    expect(await dump()).toBe(before);
    await expiresAt(server.time + 1);
    expect((await sendCompletion(owner, body)).status).toBe(204);
  });

  it('同じ ID で別の人に頼み直すことも、中身を作り直した送り直しも、成功にしない', async () => {
    const { owner, heir, other, everyone } = await family();
    const id = crypto.randomUUID();
    expect((await ask(owner, heir, id)).status).toBe(204);
    await expectError(await ask(owner, other, id), 409, 'household_changed');
    expect((await accept(heir, id)).status).toBe(204);
    const body = await newCompletion(owner, heir, id, everyone);
    const again = await newCompletion(owner, heir, id, everyone);
    expect((await sendCompletion(owner, body)).status).toBe(204);
    const before = await dump();
    for (const changed of [again, { ...body, term: 3 }, { ...body, id: crypto.randomUUID() }]) {
      await expectError(await sendCompletion(owner, changed), 403, 'forbidden');
    }
    await expectError(
      await sendCompletion(owner, { ...body, authKey: heir.authKey }),
      403,
      'proof_rejected',
    );
    expect(await dump()).toBe(before);
  });
});

describe('前のオーナーと、古い招待', () => {
  it('新しいオーナーの招待や頼みに、前のオーナーは手を出せない', async () => {
    const { owner, heir, other, outsider, everyone } = await family();
    const link = await owner.invite();
    await handOver(owner, heir, everyone);
    await settle(...everyone);
    // 前のオーナーが配ったリンクは、もう開けない
    await expectError(await outsider.openInvite(link.lookup), 404, 'not_found');
    const invite = await heir.invite();
    await outsider.join(invite);
    const handover = crypto.randomUUID();
    expect((await ask(heir, other, handover)).status).toBe(204);
    const approval = await heir.newApproval(invite.id);
    const before = await dump();
    for (const refused of [
      await owner.cancel(invite),
      await owner.sendApproval(invite.id, { ...approval, authKey: owner.authKey }),
      await owner.browser.post(invitesOf(owner.vault), { ...invite.body, authKey: owner.authKey }),
      await owner.browser.post(directInvitesOf(owner.vault), {}),
      await cancel(owner, handover),
      await accept(owner, handover),
    ]) {
      expect([400, 403, 404]).toContain(refused.status);
    }
    expect(await dump()).toBe(before);
    expect(await stateOf(owner.vault)).toMatchObject({ manager_id: heir.id, term: 2 });
  });

  it('抜けて戻った人には、抜ける前の伝言を渡さない', async () => {
    const { owner, heir, other, everyone } = await family();
    await handOver(owner, heir, everyone);
    await settle(heir, owner);
    expect((await other.leave(await other.newLeave())).status).toBe(204);
    expect(await count('household_handovers', `account_id = '${other.id}'`)).toBe(0);
    await heir.remove();
    await settle(owner);
    await admit(heir, other);
    expect((await other.shared()).handoverMessages).toEqual([]);
    expect(await other.vaultKey()).toEqual(await heir.vaultKey());
  });
});

describe('同時に届く', () => {
  const races: [string, (made: Family) => Promise<() => Promise<Response>>][] = [
    [
      '相手を「見るだけ」にする',
      async ({ owner, heir }) => {
        const body = await owner.newRole(heir, 'view');
        return () => owner.sendRole(heir, body);
      },
    ],
    [
      '抜けた人の後の、鍵の入れ替え',
      async ({ owner, outsider }) => {
        await admit(owner, outsider);
        expect((await outsider.leave(await outsider.newLeave())).status).toBe(204);
        const body = await owner.newRemoval();
        return () => owner.sendRemoval(body);
      },
    ],
    [
      '名前で招いた人が受ける',
      async ({ owner, outsider }) => {
        // 名前で招けるのは、鍵の組を持つ人だけ
        const home = outsider.vault;
        await outsider.create();
        outsider.vault = home;
        const invite = await owner.inviteDirectly(outsider);
        const body = await outsider.newAcceptance(owner);
        return () => outsider.sendAcceptance(owner.vault, invite.id, body);
      },
    ],
    [
      'もう 1 つの端末の「替える」',
      async (made) => {
        const { owner, heir, everyone } = made;
        const found = await owner.shared();
        const id = found.handover?.id ?? '';
        const body = await newCompletion(owner, heir, id, everyone);
        return () => sendCompletion(owner, body);
      },
    ],
  ];

  it.each(races)('%s のと替えるのとは、片方だけが通る', async (_, prepare) => {
    for (const isFirst of [true, false]) {
      const made = await family();
      const { owner, heir, everyone } = made;
      await agree(owner, heir);
      const act = await prepare(made);
      // 準備で人が増減すると頼みが消えるので、そのときは頼み直す
      const id = (await owner.shared()).handover?.id ?? (await agree(owner, heir));
      const inside = await count(
        'household_members',
        `vault_id = '${owner.vault}' AND ended_at IS NULL`,
      );
      const body = await newCompletion(owner, heir, id, everyone);
      const replace = () => sendCompletion(owner, body);
      const [one, two] = isFirst ? [replace, act] : [act, replace];
      const results = await Promise.all([one(), two()]);
      expect(results.filter(({ status }) => status === 204)).toHaveLength(1);
      await expectOneOwner(owner.vault);
      const replaced = results[isFirst ? 0 : 1].status === 204;
      const messages = await count('household_handovers', `vault_id = '${owner.vault}'`);
      expect(messages === 0 || messages === inside).toBe(true);
      if (replaced) expect(messages).toBe(inside);
      await run('DELETE FROM accounts');
      await run('DELETE FROM household_counts');
      await run('DELETE FROM household_handovers');
    }
  });

  it('同じ「替える」が 2 つ同時に届いても、1 回だけ替わる', async () => {
    const { owner, heir, everyone } = await family();
    const id = await agree(owner, heir);
    const body = await newCompletion(owner, heir, id, everyone);
    const results = await Promise.all([1, 2, 3].map(() => sendCompletion(owner, body)));
    expect(results.map(({ status }) => status)).toEqual([204, 204, 204]);
    expect(await count('household_handovers')).toBe(3);
    expect(await count('household_events', "kind = 'handed-over'")).toBe(1);
    expect(await stateOf(owner.vault)).toMatchObject({ manager_id: heir.id, term: 2 });
  });

  it('2 人への頼みが同時に届いても、頼みは 1 つ', async () => {
    const { owner, heir, other } = await family();
    const results = await Promise.all([ask(owner, heir), ask(owner, other)]);
    expect(results.map(({ status }) => status).sort()).toEqual([204, 409]);
  });

  it('引き受けるのと取り消すのが重なっても、頼みは残らない', async () => {
    const { owner, heir } = await family();
    for (const isFirst of [true, false]) {
      const id = crypto.randomUUID();
      expect((await ask(owner, heir, id)).status).toBe(204);
      const acts = [() => accept(heir, id), () => cancel(owner, id)];
      if (!isFirst) acts.reverse();
      await Promise.all(acts.map((act) => act()));
      expect(await stateOf(owner.vault)).toMatchObject({ handover_id: null, term: 1 });
    }
  });

  it('9 個持つ人が、2 つの保管庫を同時に譲り受けても、10 個を超えない', async () => {
    const { server, owner, heir, other, everyone } = await family();
    const first = owner.vault;
    const one = await agree(owner, heir);
    server.time += 1;
    await other.create();
    await admit(other, heir);
    const two = await agree(other, heir);
    const second = other.vault;
    await env.DB.batch(
      Array.from({ length: 9 }, (_, index) => `owned-${String(index)}`).flatMap((vault) => [
        env.DB.prepare(
          `INSERT INTO households SELECT ?1, ?2, 1, name, 1, 1, 0, 0, 0, 0, NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM households WHERE vault_id = ?3`,
        ).bind(vault, heir.id, first),
        env.DB.prepare(
          "INSERT INTO household_members VALUES (?, ?, 'x', 1, 1, 'x', 1, 1, 0, NULL, 'edit', NULL, 0)",
        ).bind(vault, heir.id),
      ]),
    );
    const bodies = [
      await newCompletion(owner, heir, one, everyone),
      await newCompletion(other, heir, two, [other, heir]),
    ];
    const results = await Promise.all([
      sendCompletion(owner, bodies[0], first),
      sendCompletion(other, bodies[1], second),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([204, 409]);
    expect(await count('households', `manager_id = '${heir.id}' AND ended_at IS NULL`)).toBe(10);
  });
});
