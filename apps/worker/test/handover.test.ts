// オーナーを譲る。docs/stage-5.md の「オーナーを譲る」と、「試すこと」の「譲る」
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { deleteExpiredHouseholdRows } from '../src/contexts/household/infrastructure/cleanup.ts';
import { count, expectError } from './support/client.ts';
import { withdraw } from './support/email-change.ts';
import {
  accept,
  agree,
  ask,
  cancel,
  follow,
  handOver,
  newCompletion,
  noteOwner,
  sendCompletion,
} from './support/handover.ts';
import { admit, type Person, setUp } from './support/household.ts';
import { DAY, runDaily } from './support/reset.ts';

/** オーナーと、編集できる 2 人 */
async function family(overrides: Parameters<typeof setUp>[1] = {}) {
  const { server, sent, owner, guest: heir, others } = await setUp(4, overrides);
  const [other, outsider] = others as [Person, Person];
  await owner.create();
  await admit(owner, heir);
  await admit(owner, other);
  outsider.vault = owner.vault;
  return { server, sent, owner, heir, other, outsider, everyone: [owner, heir, other] };
}

/** 譲った後、控えと鍵を自分のものにする */
async function settle(...people: readonly Person[]) {
  for (const person of people) {
    expect((await person.rewrap(await noteOwner(person))).status).toBe(204);
  }
}

const messages = () => count('household_handovers');

describe('頼む・引き受ける', () => {
  it('頼みは、オーナーと頼まれた人にだけ見える。引き受けても、まだ替わらない', async () => {
    const { owner, heir, other, outsider } = await family();
    const id = crypto.randomUUID();
    expect((await ask(owner, heir, id)).status).toBe(204);
    const asked = { id, accountId: heir.id, acceptedAt: null };
    expect((await owner.shared()).handover).toMatchObject(asked);
    expect((await heir.shared()).handover).toMatchObject(asked);
    expect((await other.shared()).handover).toBeNull();

    for (const person of [owner, other]) {
      await expectError(await accept(person, id), 404, 'not_found');
    }
    await expectError(await accept(outsider, id), 404, 'not_found');
    await expectError(await accept(heir, crypto.randomUUID()), 404, 'not_found');
    await expectError(await accept(heir, id, owner.authKey), 403, 'proof_rejected');
    expect((await accept(heir, id)).status).toBe(204);
    const { acceptedAt } = (await owner.shared()).handover ?? {};
    expect(acceptedAt).toEqual(expect.any(Number));
    // 応答が届かずに送り直しても、変わらない
    expect((await accept(heir, id)).status).toBe(204);
    expect(await owner.shared()).toMatchObject({ managerId: owner.id, term: 1 });
    expect(await messages()).toBe(0);
  });

  it('頼めるのは、オーナーだけが、いまも編集できる 1 人だけに', async () => {
    const { owner, heir, other, outsider } = await family();
    await owner.setRole(other, 'view');
    await expectError(await ask(heir, other), 403, 'forbidden');
    await expectError(await ask(outsider, heir), 404, 'not_found');
    for (const person of [owner, other, outsider]) {
      await expectError(await ask(owner, person), 409, 'household_changed');
    }
    const id = crypto.randomUUID();
    expect((await ask(owner, heir, id)).status).toBe(204);
    expect((await ask(owner, heir, id)).status).toBe(204);
    await owner.setRole(other, 'edit');
    await expectError(await ask(owner, other), 409, 'household_changed');
  });

  it('断るか取り消すと、もう引き受けることも替えることもできず、伝言は 1 つもない', async () => {
    const { owner, heir, other, everyone } = await family();
    for (const who of [owner, heir]) {
      const id = await agree(owner, heir);
      const completion = await newCompletion(owner, heir, id, everyone);
      await expectError(await cancel(other, id), 404, 'not_found');
      await expectError(await cancel(who, crypto.randomUUID()), 404, 'not_found');
      expect((await cancel(who, id)).status).toBe(204);
      await expectError(await accept(heir, id), 404, 'not_found');
      await expectError(await sendCompletion(owner, completion), 404, 'not_found');
      expect((await heir.shared()).handover).toBeNull();
    }
    expect(await messages()).toBe(0);
    expect(await owner.shared()).toMatchObject({ managerId: owner.id, term: 1 });
  });

  it('7 日で切れ、もう一度頼める。切れた頼みは片付く', async () => {
    const { server, owner, heir, everyone } = await family();
    const id = await agree(owner, heir);
    const completion = await newCompletion(owner, heir, id, everyone);
    await env.DB.prepare('UPDATE households SET handover_expires_at = ?').bind(server.time).run();
    expect((await owner.shared()).handover).toBeNull();
    await expectError(await accept(heir, id), 404, 'not_found');
    await expectError(await sendCompletion(owner, completion), 404, 'not_found');
    expect((await ask(owner, heir)).status).toBe(204);
    await deleteExpiredHouseholdRows(server.env.DB, server.time + 6 * DAY);
    expect(await count('households', 'handover_id IS NOT NULL')).toBe(1);
    await deleteExpiredHouseholdRows(server.env.DB, server.time + 7 * DAY);
    expect(await count('households', 'handover_id IS NOT NULL')).toBe(0);
  });

  it('オーナーの保管庫を 10 個持っている人は、引き受けられない', async () => {
    const { owner, heir } = await family();
    await env.DB.batch(
      Array.from({ length: 10 }, (_, index) => `owned-${String(index)}`).flatMap((vault) => [
        env.DB.prepare(
          `INSERT INTO households SELECT ?1, ?2, 1, name, 1, 1, 0, 0, 0, 0, NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM households WHERE vault_id = ?3`,
        ).bind(vault, heir.id, owner.vault),
        env.DB.prepare(
          "INSERT INTO household_members VALUES (?, ?, 'x', 1, 1, 'x', 1, 1, 0, NULL, 'edit', NULL, 0)",
        ).bind(vault, heir.id),
      ]),
    );
    const id = crypto.randomUUID();
    expect((await ask(owner, heir, id)).status).toBe(204);
    await expectError(await accept(heir, id), 409, 'owned_household_limit_reached');
  });

  it('スイッチを切ると、頼むことだけを止める。頼んだ譲渡は、上限に達していても終えられる', async () => {
    const { server, owner, heir, other, everyone } = await family();
    const id = crypto.randomUUID();
    expect((await ask(owner, heir, id)).status).toBe(204);
    Object.assign(server.env, { HOUSEHOLD_ENABLED: 'false', HOUSEHOLD_DAILY_LIMIT: '1' });
    await expectError(await ask(owner, other), 404, 'not_found');
    expect((await accept(heir, id)).status).toBe(204);
    const completion = await newCompletion(owner, heir, id, everyone);
    expect((await sendCompletion(owner, completion)).status).toBe(204);
    Object.assign(server.env, { HOUSEHOLD_ENABLED: 'true' });
    await expectError(await ask(heir, other), 429, 'daily_limit_reached');
  });
});

describe('替える', () => {
  it('全員が、伝言だけで新しいオーナーを確かめられる。前のオーナーは編集できる人として残る', async () => {
    const { server, owner, heir, other, outsider, everyone } = await family();
    const vaultKey = await owner.vaultKey();
    await owner.invite();
    server.time += 1_000;
    await handOver(owner, heir, everyone);
    expect(await owner.shared()).toMatchObject({
      managerId: heir.id,
      ...{ term: 2, keyVersion: 1, invites: [], handover: null },
    });
    for (const person of everyone) {
      expect((await person.shared()).handoverMessages).toHaveLength(1);
      expect((await follow(person)).managers).toMatchObject([
        { account: owner.id, term: 1, lastKeyVersion: 1 },
        { account: heir.id, term: 2 },
      ]);
    }
    expect((await follow(heir)).members?.map(({ account }) => account)).toEqual([
      owner.id,
      other.id,
    ]);
    expect((await owner.events())[0]).toMatchObject({ kind: 'handed-over', accountId: heir.id });
    await settle(...everyone);
    expect((await heir.shared()).roster).toMatchObject({ term: 2 });
    for (const person of everyone) expect(await person.vaultKey()).toEqual(vaultKey);

    // 新しいオーナーは、招くことも、前のオーナーを外すこともできる
    await admit(heir, outsider);
    await heir.remove(owner);
    expect((await owner.list()).households).toEqual([]);
    expect(await count('household_handovers', `account_id = '${owner.id}'`)).toBe(0);
    expect(await outsider.vaultKey()).toEqual(await heir.vaultKey());
  });

  it('譲った人のエージェントは、前にメンバーとして許されていても、不可から始まる', async () => {
    const { owner, heir, other, everyone } = await family();
    await env.DB.prepare('UPDATE household_members SET agent_allowed = 1').run();
    await handOver(owner, heir, everyone);
    const { members } = await other.shared();
    const allowed = Object.fromEntries(members.map((it) => [it.accountId, it.agentAllowed]));
    expect(allowed).toMatchObject({ [owner.id]: false, [other.id]: true });
  });

  it('前のオーナーは、オーナーだけの操作のどれもできない', async () => {
    const { owner, heir, other, everyone } = await family();
    const [invite, removal, role, name] = [
      await owner.newInvite(),
      await owner.newRemoval(other),
      await owner.newRole(other, 'view'),
      await owner.newRename('household', '別の名前'),
    ];
    const body = await handOver(owner, heir, everyone);
    const roster = await owner.newRoster();
    const rewrap = { ...(await noteOwner(owner)), roster };
    for (const refused of [
      await owner.sendInvite(invite),
      await owner.sendRemoval(removal),
      await owner.sendRole(other, role),
      await owner.sendRename('household', name),
      await owner.disband(),
      await ask(owner, other),
      await sendCompletion(owner, { ...body, id: crypto.randomUUID(), accountId: other.id }),
      // 名簿も作れない
      await owner.rewrap(rewrap),
    ]) {
      await expectError(refused, 403, 'forbidden');
    }
    expect((await owner.leave(await owner.newLeave())).status).toBe(204);
  });

  it('応答が届かずに送り直しても、2 度は替わらない。もう一度譲った後でも同じ', async () => {
    const { owner, heir, other, everyone } = await family();
    const body = await handOver(owner, heir, everyone);
    expect((await sendCompletion(owner, body)).status).toBe(204);
    await settle(heir);
    await handOver(heir, other, everyone);
    expect((await sendCompletion(owner, body)).status).toBe(204);
    expect(await owner.shared()).toMatchObject({ managerId: other.id, term: 3 });
    expect(await count('household_events', "kind = 'handed-over'")).toBe(2);
    // 順にたどると、2 つ目は、1 つ目で知った人の鍵で開く
    expect((await follow(owner)).managers.map(({ account }) => account)).toEqual([
      owner.id,
      heir.id,
      other.id,
    ]);
  });

  it('条件が 1 つでも合わなければ、何も書かずに断る', async () => {
    const { owner, heir, other, outsider, everyone } = await family();
    const asked = crypto.randomUUID();
    expect((await ask(owner, heir, asked)).status).toBe(204);
    const body = await newCompletion(owner, heir, asked, everyone);
    // まだ引き受けていない
    await expectError(await sendCompletion(owner, body), 404, 'not_found');
    expect((await accept(heir, asked)).status).toBe(204);
    const [first, ...rest] = body.messages;
    if (!first) throw new Error('unexpected');
    const cases: [object, number, Parameters<typeof expectError>[2]][] = [
      [{ authKey: heir.authKey }, 403, 'proof_rejected'],
      [{ id: crypto.randomUUID() }, 404, 'not_found'],
      [{ accountId: other.id }, 404, 'not_found'],
      [{ keyVersion: 2 }, 409, 'vault_key_changed'],
      [{ term: 3 }, 409, 'household_changed'],
      [{ term: 1 }, 400, 'invalid_request'],
      [{ messages: rest }, 409, 'household_changed'],
      [
        { messages: [...body.messages, { ...first, accountId: outsider.id }] },
        409,
        'household_changed',
      ],
      [{ messages: [first, ...body.messages] }, 400, 'invalid_request'],
    ];
    for (const [change, status, error] of cases) {
      await expectError(await sendCompletion(owner, { ...body, ...change }), status, error);
    }
    await env.DB.prepare('UPDATE households SET check_due = 1').run();
    await expectError(await sendCompletion(owner, body), 409, 'household_changed');
    await env.DB.prepare('UPDATE households SET check_due = 0, version_floor = 2000').run();
    await expectError(await sendCompletion(owner, body), 409, 'household_changed');
    await env.DB.prepare('UPDATE households SET version_floor = 0').run();
    await env.DB.prepare("UPDATE household_members SET role = 'view' WHERE account_id = ?")
      .bind(heir.id)
      .run();
    await expectError(await sendCompletion(owner, body), 409, 'household_changed');
    await env.DB.prepare("UPDATE household_members SET role = 'edit'").run();
    expect(await messages()).toBe(0);
    expect((await sendCompletion(owner, body)).status).toBe(204);
  });

  it('相手が退会の手続きをしていたら、頼むことも替えることもできない', async () => {
    const { owner, heir, everyone } = await family();
    const id = await agree(owner, heir);
    const body = await newCompletion(owner, heir, id, everyone);
    expect((await withdraw(heir.browser, heir.account)).status).toBe(204);
    await expectError(await sendCompletion(owner, body), 409, 'household_changed');
    expect((await cancel(owner, id)).status).toBe(204);
    await expectError(await ask(owner, heir), 409, 'household_changed');
  });

  it('入れ替えが要る印があっても譲れ、印は残って、新しいオーナーが入れ替える', async () => {
    const { owner, heir, other, everyone } = await family();
    expect((await other.leave(await other.newLeave())).status).toBe(204);
    await handOver(
      owner,
      heir,
      everyone.filter((person) => person !== other),
    );
    expect(await heir.shared()).toMatchObject({ needsNewKey: true, left: [{}] });
    await settle(heir, owner);
    await heir.remove();
    expect(await owner.shared()).toMatchObject({ needsNewKey: false, keyVersion: 2, term: 2 });
  });
});

describe('途中で、ほかのことが起きたとき', () => {
  it('外す・抜ける・認める・名前の招待を受ける・権限を下げると、頼みは消える', async () => {
    const { owner, heir, other, outsider } = await family();
    const gone = async () => {
      expect((await owner.shared()).handover).toBeNull();
      expect((await heir.shared()).handover).toBeNull();
    };
    await agree(owner, heir);
    await admit(owner, outsider);
    await gone();
    await agree(owner, heir);
    await owner.remove(outsider);
    await gone();
    await agree(owner, heir);
    const invite = await owner.inviteDirectly(outsider);
    expect((await owner.shared()).handover).not.toBeNull();
    const acceptance = await outsider.newAcceptance(owner);
    expect((await outsider.sendAcceptance(owner.vault, invite.id, acceptance)).status).toBe(204);
    await gone();
    await agree(owner, heir);
    expect((await outsider.leave(await outsider.newLeave())).status).toBe(204);
    await gone();
    await agree(owner, heir);
    await owner.setRole(other, 'view');
    expect((await owner.shared()).handover).not.toBeNull();
    await owner.setRole(heir, 'view');
    await gone();
    expect(await messages()).toBe(0);
  });

  it('頼まれた人のアカウントが消えると、頼みも伝言も消える', async () => {
    const { server, owner, heir, other, everyone } = await family();
    await handOver(owner, other, everyone);
    await settle(other);
    await agree(other, heir);
    await withdraw(heir.browser, heir.account);
    await env.DB.prepare('UPDATE accounts SET detached_at = detached_at - ?')
      .bind(30 * DAY)
      .run();
    await runDaily(server);
    expect(await other.shared()).toMatchObject({ handover: null, managerId: other.id });
    expect(await messages()).toBe(2);
  });

  const races: [
    string,
    (made: Awaited<ReturnType<typeof family>>, id: string) => Promise<() => Promise<Response>>,
  ][] = [
    [
      '相手を外す',
      async ({ owner, heir }) => {
        const body = await owner.newRemoval(heir);
        return () => owner.sendRemoval(body);
      },
    ],
    [
      'ほかの人を外す',
      async ({ owner, other }) => {
        const body = await owner.newRemoval(other);
        return () => owner.sendRemoval(body);
      },
    ],
    [
      '認める',
      async ({ owner, outsider }) => {
        const invite = await owner.invite();
        await outsider.join(invite);
        const body = await owner.newApproval(invite.id);
        return () => owner.sendApproval(invite.id, body);
      },
    ],
    [
      '相手が抜ける',
      async ({ heir }) => {
        const body = await heir.newLeave();
        return () => heir.leave(body);
      },
    ],
    [
      'ほかの人が抜ける',
      async ({ other }) => {
        const body = await other.newLeave();
        return () => other.leave(body);
      },
    ],
    ['取り消す', ({ owner }, id) => Promise.resolve(() => cancel(owner, id))],
    ['断る', ({ heir }, id) => Promise.resolve(() => cancel(heir, id))],
  ];
  it.each(races)(
    '%s のと替えるのとが重なっても、オーナーは 1 人で、だれも鍵を失わない',
    async (name, prepare) => {
      for (const isFirst of [true, false]) {
        const made = await family();
        const { owner, heir, other, outsider, everyone } = made;
        const id = await agree(owner, heir);
        const body = await newCompletion(owner, heir, id, everyone);
        const act = await prepare(made, id);
        const replace = () => sendCompletion(owner, body);
        const [one, two] = isFirst ? [replace, act] : [act, replace];
        const [first, second] = await Promise.all([one(), two()]);
        const [replaced, acted] = isFirst ? [first, second] : [second, first];
        const changed = replaced.status === 204;
        // 抜けることだけは、替わった後でもできる
        if (!(name.includes('抜ける') && changed)) {
          expect([replaced.status, acted.status].filter((status) => status === 204)).toHaveLength(
            1,
          );
        }
        const members = [...everyone, outsider];
        const inside: Person[] = [];
        for (const person of members) {
          if ((await person.list()).households.some((home) => home.id === owner.vault)) {
            inside.push(person);
          }
        }
        const managers = new Set<string | null>();
        for (const person of inside) managers.add((await person.shared()).managerId);
        expect(managers.size).toBe(1);
        expect(await messages()).toBe(changed ? inside.length : 0);
        if (changed && !inside.includes(heir)) {
          // 譲り受けた人がすぐ抜けることはできない
          throw new Error('the new owner left');
        }
        const keys = [];
        for (const person of inside) {
          if (changed) await settle(person);
          keys.push(await person.vaultKey());
        }
        for (const key of keys) expect(key).toEqual(keys[0]);
        expect(inside).toContain(owner);
        if (inside.includes(other)) expect(keys.length).toBeGreaterThanOrEqual(2);
        await env.DB.prepare('DELETE FROM accounts').run();
        await env.DB.prepare('DELETE FROM household_counts').run();
        await env.DB.prepare('DELETE FROM household_handovers').run();
      }
    },
  );
});
