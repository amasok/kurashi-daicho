// 名前で招くのを、壊しにいく側のテスト (docs/stage-5.md の「名前で招く」と「API」)。名前は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { count } from './support/client.ts';
import { meteredD1 } from './support/metered.ts';
import { admit, type Person, setUp, SHARED } from './support/household.ts';

const invited = async (people = 2, overrides: Parameters<typeof setUp>[1] = {}) => {
  const made = await setUp(people, overrides);
  await made.owner.create();
  for (const person of [made.guest, ...made.others]) await person.create();
  return made;
};

const statusOf = async (response: Promise<Response>) => {
  const found = await response;
  const body = await found.text();
  return body === ''
    ? found.status
    : `${String(found.status)} ${(JSON.parse(body) as { error: string }).error}`;
};

const at = (people: readonly Person[], index: number): Person => {
  const person = people[index];
  if (!person) throw new Error('unexpected');
  return person;
};

const joinedHeads = async (vault: string) => {
  const row = await env.DB.prepare(
    'SELECT count(*) AS heads FROM household_members WHERE vault_id = ? AND ended_at IS NULL',
  )
    .bind(vault)
    .first<{ heads: number }>();
  return row?.heads;
};

const both = async (actions: (() => Promise<Response>)[], order: number) => {
  const ordered = order === 0 ? actions : [...actions].reverse();
  const statuses = await Promise.all(ordered.map(async (send) => (await send()).status));
  return order === 0 ? statuses : statuses.reverse();
};

describe('受けるのと、ほかの操作を同時に流す', () => {
  it.each([0, 1])('断るのと同時なら、片方だけが通る (順 %i)', async (order) => {
    const { owner, guest } = await invited();
    const invite = await owner.inviteDirectly(guest);
    const body = await guest.newAcceptance(owner);
    const [accepted, declined] = await both(
      [
        () => guest.sendAcceptance(owner.vault, invite.id, body),
        () => guest.endDirectInvite(owner.vault, invite.id),
      ],
      order,
    );
    expect([accepted, declined].filter((status) => status === 204)).toHaveLength(1);
    expect(await joinedHeads(owner.vault)).toBe(accepted === 204 ? 2 : 1);
    expect(await count('household_direct_invites')).toBe(0);
  });

  it.each([0, 1])(
    '鍵の入れ替えを頼む取り消しと同時なら、片方だけが通り、印は取り消せたときだけ (順 %i)',
    async (order) => {
      const { owner, guest } = await invited();
      const invite = await owner.inviteDirectly(guest);
      const body = await guest.newAcceptance(owner);
      const [accepted, cancelled] = await both(
        [
          () => guest.sendAcceptance(owner.vault, invite.id, body),
          () => owner.endDirectInvite(owner.vault, invite.id, { replaceKey: true }),
        ],
        order,
      );
      expect([accepted, cancelled].filter((status) => status === 204)).toHaveLength(1);
      expect((await owner.shared()).needsNewKey).toBe(cancelled === 204);
      expect(await joinedHeads(owner.vault)).toBe(accepted === 204 ? 2 : 1);
    },
  );

  it.each([0, 1])(
    '7 人と招待 1 つのときは、リンクで認めても 9 人にならない (順 %i)',
    async (order) => {
      const { owner, guest, others } = await invited(9);
      const people = [...others];
      const late = people.pop();
      if (!late) throw new Error('unexpected');
      for (const person of people) await admit(owner, person);
      const link = await owner.invite();
      await late.join(link);
      const approval = await owner.newApproval(link.id);
      const invite = await owner.inviteDirectly(guest);
      // 招いた後の控えと名簿の版に合わせる
      const { notes, roster } = await owner.newDirectInvite(guest);
      const body = await guest.newAcceptance(owner);
      // 先に認めようとしても、招待の分の席は空かない
      expect(await statusOf(owner.sendApproval(link.id, { ...approval, notes, roster }))).toBe(
        '409 household_full',
      );
      const [accepted, approved] = await both(
        [
          () => guest.sendAcceptance(owner.vault, invite.id, body),
          () => owner.sendApproval(link.id, { ...approval, notes, roster }),
        ],
        order,
      );
      expect([accepted, approved]).toEqual([204, 409]);
      expect(await joinedHeads(owner.vault)).toBe(8);
    },
  );

  it.each([0, 1])(
    '6 人と招待 1 つのときは、受けるのと認めるのがどちらも通り、8 人 (順 %i)',
    async (order) => {
      const { owner, guest, others } = await invited(8);
      const people = [...others];
      const late = people.pop();
      if (!late) throw new Error('unexpected');
      for (const person of people) await admit(owner, person);
      const link = await owner.invite();
      await late.join(link);
      const approval = await owner.newApproval(link.id);
      const invite = await owner.inviteDirectly(guest);
      const { notes, roster } = await owner.newDirectInvite(guest);
      const body = await guest.newAcceptance(owner);
      const statuses = await both(
        [
          () => guest.sendAcceptance(owner.vault, invite.id, body),
          () => owner.sendApproval(link.id, { ...approval, notes, roster }),
        ],
        order,
      );
      expect(statuses).toEqual([204, 204]);
      expect(await joinedHeads(owner.vault)).toBe(8);
    },
  );

  it('同じ招待を 2 つの端末が同時に受けても、1 人分しか増えない', async () => {
    const { owner, guest } = await invited();
    const invite = await owner.inviteDirectly(guest);
    const [first, second] = [await guest.newAcceptance(owner), await guest.newAcceptance(owner)];
    const statuses = await Promise.all(
      [first, second].map(async (body) =>
        statusOf(guest.sendAcceptance(owner.vault, invite.id, body)),
      ),
    );
    expect(statuses.filter((status) => status === 204)).toHaveLength(1);
    expect(await joinedHeads(owner.vault)).toBe(2);
    expect(await count('household_events')).toBe(1);
  });

  it('オーナーの 2 つの端末が同じ人を同時に招いても、招待は 1 つ', async () => {
    const { owner, guest } = await invited();
    const bodies = [await owner.newDirectInvite(guest), await owner.newDirectInvite(guest)];
    const statuses = await Promise.all(
      bodies.map(async (body) => statusOf(owner.sendDirectInvite(body))),
    );
    expect(statuses.sort()).toEqual([204, '409 household_changed']);
    expect(await count('household_direct_invites')).toBe(1);
  });
});

describe('断られた要求は、D1 に 1 行も書かない', () => {
  it('招く・取り消す・受けるの、どの断り方でも', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { server, owner, guest, others } = await invited(4, { DB });
    const [member, friend] = [at(others, 0), at(others, 1)];
    await admit(owner, member);
    const invite = await owner.inviteDirectly(guest);
    const next = await owner.newDirectInvite(friend);
    const body = await guest.newAcceptance(owner);
    const again = await owner.newDirectInvite(guest);
    const accept = (changed: object, person: Person = guest, id = invite.id) =>
      person.sendAcceptance(owner.vault, id, { ...body, authKey: person.authKey, ...changed });
    const refused: [string | number, () => Promise<Response>][] = [
      // 招く
      ['403 forbidden', () => member.sendDirectInvite({ ...next, authKey: member.authKey })],
      [
        '404 not_found',
        () => friend.sendDirectInvite({ ...next, authKey: friend.authKey }, owner.vault),
      ],
      ['403 proof_rejected', () => owner.sendDirectInvite({ ...next, authKey: guest.authKey })],
      ['409 vault_key_changed', () => owner.sendDirectInvite({ ...next, keyVersion: 2 })],
      [
        '409 household_changed',
        () => owner.sendDirectInvite({ ...next, roster: { ...next.roster, version: 99 } }),
      ],
      ['409 household_changed', () => owner.sendDirectInvite({ ...next, id: invite.id })],
      ['409 already_in_household', () => owner.sendDirectInvite({ ...next, accountId: member.id })],
      ['409 household_changed', () => owner.sendDirectInvite(again)],
      // 取り消す・断る
      ['404 not_found', () => member.endDirectInvite(owner.vault, invite.id)],
      ['404 not_found', () => member.endDirectInvite(owner.vault, invite.id, { replaceKey: true })],
      ['404 not_found', () => friend.endDirectInvite(owner.vault, invite.id, { replaceKey: true })],
      // 自分の保管庫の ID に、よその招待の ID を付けても、消せない
      [
        '404 not_found',
        () => friend.endDirectInvite(friend.vault, invite.id, { replaceKey: true }),
      ],
      ['403 forbidden', () => guest.endDirectInvite(owner.vault, invite.id, { replaceKey: true })],
      [
        '400 invalid_request',
        () => owner.endDirectInvite(owner.vault, invite.id, { replaceKey: 1 }),
      ],
      // 受ける
      ['409 already_in_household', () => accept({}, member)],
      ['404 not_found', () => accept({}, friend)],
      ['404 not_found', () => accept({}, guest, crypto.randomUUID())],
      ['403 proof_rejected', () => accept({ authKey: friend.authKey })],
      ['409 vault_key_changed', () => accept({ keyVersion: 2 })],
      ['409 household_changed', () => accept({ memberName: { ...body.memberName, version: 3 } })],
      ['400 invalid_request', () => accept({ role: 'edit' })],
      ['413 payload_too_large', () => accept({ padding: 'a'.repeat(9 * 1024) })],
      [
        '413 payload_too_large',
        () => owner.sendDirectInvite({ ...next, padding: 'a'.repeat(41 * 1024) }),
      ],
    ];
    const before = written();
    for (const [index, [expected, send]] of refused.entries()) {
      expect([index, await statusOf(send())]).toEqual([index, expected]);
    }
    expect(written() - before).toBe(0);

    // スイッチを切っている間
    server.env.HOUSEHOLD_ENABLED = 'false';
    expect(await statusOf(owner.sendDirectInvite(next))).toBe('404 not_found');
    expect(await statusOf(accept({}))).toBe('404 not_found');
    expect(written() - before).toBe(0);
  });

  it('切れた招待は、受けられず、何も書かない。切れる直前は受けられる', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { server, owner, guest, others } = await invited(3, { DB });
    const friend = at(others, 0);
    const invite = await owner.inviteDirectly(guest);
    const body = await guest.newAcceptance(owner);
    const expireAt = (time: number) =>
      env.DB.prepare('UPDATE household_direct_invites SET expires_at = ?').bind(time).run();
    await expireAt(server.time);
    const before = written();
    expect(await statusOf(guest.sendAcceptance(owner.vault, invite.id, body))).toBe(
      '404 not_found',
    );
    expect(written() - before).toBe(0);
    await expireAt(server.time + 1);
    expect(await statusOf(guest.sendAcceptance(owner.vault, invite.id, body))).toBe(204);
    expect((await friend.list()).received).toEqual([]);
  });

  it('人の確かめ直しを待つ間は、招くことも受けることもできない', async () => {
    const { owner, guest, others } = await invited(3);
    const invite = await owner.inviteDirectly(guest);
    const next = await owner.newDirectInvite(at(others, 0));
    const body = await guest.newAcceptance(owner);
    await env.DB.prepare('UPDATE households SET check_due = 1').run();
    expect((await guest.list()).received).toEqual([]);
    expect(await statusOf(guest.sendAcceptance(owner.vault, invite.id, body))).toBe(
      '404 not_found',
    );
    expect(await statusOf(owner.sendDirectInvite(next))).toBe('409 household_changed');
    expect(await count('household_direct_invites')).toBe(1);
  });

  it('入っている保管庫が 20 個の人は、受けられない', async () => {
    const { owner, guest } = await invited();
    const invite = await owner.inviteDirectly(guest);
    const body = await guest.newAcceptance(owner);
    for (let index = 0; index < 19; index += 1) {
      const id = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO vaults VALUES (?, 'household', 1, 0, NULL, 0)").bind(id),
        env.DB.prepare(
          "INSERT INTO household_members (vault_id, account_id, name, name_key_version, name_version, notes, notes_version, notes_term, joined_at, ended_at, role, ended_by) VALUES (?, ?, '', 1, 1, '', 1, 1, 0, NULL, 'edit', NULL)",
        ).bind(id, guest.id),
      ]);
    }
    expect(await statusOf(guest.sendAcceptance(owner.vault, invite.id, body))).toBe(
      '409 household_limit_reached',
    );
    expect(await joinedHeads(owner.vault)).toBe(1);
    expect(await count('household_direct_invites')).toBe(1);
  });
});

describe('名簿と相手の控えを送らない、1 つ前の画面', () => {
  it('作る・認める・包み直す・入れ替えるが、そのまま通る', async () => {
    const { owner, guest, others } = await setUp(3);
    const friend = at(others, 0);
    const household = await owner.newHousehold();
    expect(household).not.toHaveProperty('roster');
    expect(await statusOf(owner.browser.post(SHARED, household))).toBe(204);
    owner.vault = household.id;
    expect((await owner.shared()).roster).toBeNull();

    for (const person of [guest, friend]) {
      const link = await owner.invite();
      await person.join(link);
      const approval = await owner.newApproval(link.id);
      expect(approval).not.toHaveProperty('roster');
      expect(approval).not.toHaveProperty('contacts');
      expect(await statusOf(owner.sendApproval(link.id, approval))).toBe(204);
      person.vault = owner.vault;
      const rewrap = await person.newRewrap();
      expect(rewrap).not.toHaveProperty('contacts');
      expect(await statusOf(person.rewrap(rewrap))).toBe(204);
    }
    const removal = await owner.newRemoval(friend);
    expect(removal).not.toHaveProperty('roster');
    expect(await statusOf(owner.sendRemoval(removal))).toBe(204);
    expect((await owner.shared()).roster).toBeNull();
    expect((await owner.list()).contacts).toBeNull();
  });

  it('名簿の要らない版の要求は、名簿のある保管庫の版を動かさない', async () => {
    const { owner, guest, others } = await invited(3);
    await admit(owner, guest);
    await owner.inviteDirectly(at(others, 0));
    const before = (await owner.shared()).roster;
    const removal = await owner.newRemoval(guest);
    expect(removal).not.toHaveProperty('roster');
    expect(await statusOf(owner.sendRemoval(removal))).toBe(204);
    expect((await owner.shared()).roster).toEqual(before);
    expect((await owner.shared()).directInvites).toEqual([]);
  });
});

describe('おかしな中身', () => {
  it('名簿の印が重なる・8 人分ある・長すぎるものは、受け取らない', async () => {
    const { owner, guest } = await invited();
    const body = await owner.newDirectInvite(guest);
    const [seal] = body.roster.seals;
    if (!seal) throw new Error('unexpected');
    const eight = Array.from({ length: 8 }, () => ({ ...seal, accountId: crypto.randomUUID() }));
    const long = 'A'.repeat(4000);
    for (const changed of [
      { roster: { ...body.roster, seals: [seal, seal] } },
      { roster: { ...body.roster, seals: eight } },
      { roster: { ...body.roster, content: long } },
      { roster: { ...body.roster, version: 1.5 } },
      { content: long },
      { notes: { ...body.notes, version: -1 } },
      { accountId: "' OR 1=1 --" },
      { id: '' },
      { term: 1 },
    ]) {
      expect(await statusOf(owner.sendDirectInvite({ ...body, ...changed }))).toBe(
        '400 invalid_request',
      );
    }
    expect(await count('household_direct_invites')).toBe(0);
  });
});
