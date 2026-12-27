// 名前で招く (docs/stage-5.md の「名前で招く」と「名簿」)。中身の確かめは、端末 (apps/web) のテストで見る
import { env } from 'cloudflare:workers';
import { deleteExpiredHouseholdRows } from '../src/contexts/household/infrastructure/cleanup.ts';
import { leaveAllHouseholds } from '../src/contexts/household/infrastructure/departures.ts';
import { DEPARTURE_ACCESS } from '../src/app/dependencies/household.ts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { describe, expect, it } from 'vitest';
import { base64Url, count } from './support/client.ts';
import {
  admit,
  directInvitesOf,
  invitesOf,
  type Person,
  setUp,
  SHARED,
} from './support/household.ts';
import { DAY } from './support/reset.ts';

const invited = async (people = 2, overrides: Parameters<typeof setUp>[1] = {}) => {
  const made = await setUp(people, overrides);
  await made.owner.create();
  // 招かれる人の鍵の組は、リンクで招かれたときに作られている
  for (const person of [made.guest, ...made.others]) await person.create();
  return made;
};

const statusOf = async (response: Promise<Response>) => {
  const { status, body } = await response.then(async (it) => ({
    status: it.status,
    body: await it.text(),
  }));
  return body === ''
    ? status
    : `${String(status)} ${(JSON.parse(body) as { error: string }).error}`;
};

const accept = async (owner: Person, guest: Person, invite: string) =>
  statusOf(guest.sendAcceptance(owner.vault, invite, await guest.newAcceptance(owner)));

describe('名前で招く', () => {
  it('招くと相手に届き、受けると、認め直さずに入る', async () => {
    const { owner, guest, server } = await invited();
    const invite = await owner.inviteDirectly(guest, 'view');
    const [received] = (await guest.list()).received;
    expect(received).toEqual({
      id: invite.id,
      householdId: owner.vault,
      managerId: owner.id,
      term: 1,
      role: 'view',
      keyVersion: 1,
      content: invite.content,
      keyWrap: invite.keyWrap,
      expiresAt: server.time + 7 * DAY,
      members: 1,
      notesVersion: 0,
      nameVersion: 0,
      agentAccess: false,
    });
    // 受けるまでは、入っていない
    expect((await guest.list()).households.map(({ id }) => id)).not.toContain(owner.vault);
    expect((await owner.shared()).directInvites).toEqual([
      { id: invite.id, accountId: guest.id, role: 'view', expiresAt: received?.expiresAt },
    ]);
    expect((await owner.list()).received).toEqual([]);

    const body = await guest.newAcceptance(owner);
    server.time += 1_000;
    expect(await statusOf(guest.sendAcceptance(owner.vault, invite.id, body))).toBe(204);
    expect(await statusOf(guest.sendAcceptance(owner.vault, invite.id, body))).toBe(204);
    guest.vault = owner.vault;
    const found = await guest.shared();
    expect(found).toMatchObject({ keyWrap: { kind: 'shared' }, directInvites: [] });
    expect(found.members.map(({ accountId, role }) => [accountId, role])).toEqual([
      [owner.id, 'edit'],
      [guest.id, 'view'],
    ]);
    expect(await guest.vaultKey()).toEqual(await owner.vaultKey());
    expect((await owner.events()).map(({ kind, accountId }) => [kind, accountId])).toEqual([
      ['joined', guest.id],
    ]);
    expect((await guest.list()).received).toEqual([]);
    expect((await owner.shared()).directInvites).toEqual([]);
    expect(await count('household_direct_invites')).toBe(0);
  });

  it('送り直しても 1 つ。もういる人と、招待中の人は招けない', async () => {
    const { owner, guest, others } = await invited(3);
    const [friend] = others;
    if (!friend) throw new Error('unexpected');
    const body = await owner.inviteDirectly(guest);
    expect(await statusOf(owner.sendDirectInvite(body))).toBe(204);
    expect(await count('household_direct_invites')).toBe(1);
    expect(await statusOf(owner.sendDirectInvite(await owner.newDirectInvite(guest)))).toBe(
      '409 household_changed',
    );
    await admit(owner, friend);
    expect(await statusOf(owner.sendDirectInvite(await owner.newDirectInvite(friend)))).toBe(
      '409 already_in_household',
    );
    const next = await owner.newDirectInvite(guest);
    expect(await statusOf(owner.sendDirectInvite({ ...next, accountId: owner.id }))).toBe(
      '409 already_in_household',
    );
    expect(
      await statusOf(
        owner.sendDirectInvite({ ...next, accountId: crypto.randomUUID(), id: body.id }),
      ),
    ).toBe('409 household_changed');
  });

  it('相手が使えないアカウントでも、オーナーには同じに見える', async () => {
    const { owner, guest } = await invited();
    const body = { ...(await owner.newDirectInvite(guest)), accountId: crypto.randomUUID() };
    expect(await statusOf(owner.sendDirectInvite(body))).toBe(204);
    expect((await owner.shared()).directInvites).toMatchObject([{ accountId: body.accountId }]);
  });

  it('招けるのは、オーナーだけ。証しと、いまの鍵と、続きの版が要る', async () => {
    const { owner, guest, others } = await invited(3);
    const [friend] = others;
    if (!friend) throw new Error('unexpected');
    const body = await owner.newDirectInvite(friend);
    expect(
      await statusOf(guest.sendDirectInvite({ ...body, authKey: guest.authKey }, owner.vault)),
    ).toBe('404 not_found');
    await admit(owner, guest);
    expect(await statusOf(guest.sendDirectInvite({ ...body, authKey: guest.authKey }))).toBe(
      '403 forbidden',
    );
    const next = await owner.newDirectInvite(friend);
    for (const [changed, expected] of [
      [{ authKey: friend.authKey }, '403 proof_rejected'],
      [{ keyVersion: 2 }, '409 vault_key_changed'],
      [{ notes: { ...next.notes, version: next.notes.version + 1 } }, '409 household_changed'],
      [{ roster: { ...next.roster, version: next.roster.version + 1 } }, '409 household_changed'],
      [{ role: 'manager' }, '400 invalid_request'],
      [{ roster: undefined }, '400 invalid_request'],
    ] as const) {
      expect(await statusOf(owner.sendDirectInvite({ ...next, ...changed }))).toBe(expected);
    }
    expect(await count('household_direct_invites')).toBe(0);
    expect(await statusOf(owner.sendDirectInvite(next))).toBe(204);
  });

  it('受けられるのは宛先の人だけ。ほかの人には、ないのと同じ', async () => {
    const { owner, guest, others } = await invited(3);
    const [friend] = others;
    if (!friend) throw new Error('unexpected');
    const invite = await owner.inviteDirectly(guest);
    const body = await guest.newAcceptance(owner);
    expect((await friend.list()).received).toEqual([]);
    const send = (person: Person, changed: object = {}) =>
      statusOf(
        person.sendAcceptance(owner.vault, invite.id, {
          ...body,
          authKey: person.authKey,
          ...changed,
        }),
      );
    expect(await send(friend)).toBe('404 not_found');
    expect(await statusOf(friend.endDirectInvite(owner.vault, invite.id))).toBe('404 not_found');
    expect(await statusOf(guest.sendAcceptance(owner.vault, crypto.randomUUID(), body))).toBe(
      '404 not_found',
    );
    expect(await send(guest, { authKey: friend.authKey })).toBe('403 proof_rejected');
    expect(await send(guest, { keyVersion: 2 })).toBe('409 vault_key_changed');
    expect(await send(guest, { notes: { ...body.notes, version: 2 } })).toBe(
      '409 household_changed',
    );
    expect(await send(guest)).toBe(204);
  });

  it('7 日で切れ、次の片付けで消える。切れた後は、招き直せる', async () => {
    const { owner, guest, server } = await invited();
    const invite = await owner.inviteDirectly(guest);
    const body = await guest.newAcceptance(owner);
    await env.DB.prepare('UPDATE household_direct_invites SET expires_at = ?')
      .bind(server.time)
      .run();
    expect((await guest.list()).received).toEqual([]);
    expect((await owner.shared()).directInvites).toEqual([]);
    expect(await statusOf(guest.sendAcceptance(owner.vault, invite.id, body))).toBe(
      '404 not_found',
    );
    await owner.inviteDirectly(guest);
    expect(await count('household_direct_invites')).toBe(1);
    await deleteExpiredHouseholdRows(env.DB, server.time);
    expect(await count('household_direct_invites')).toBe(1);
    await deleteExpiredHouseholdRows(env.DB, server.time + 7 * DAY);
    expect(await count('household_direct_invites')).toBe(0);
  });

  it('断ると消える。断る人は、入れ替えの印を付けられない', async () => {
    const { owner, guest } = await invited();
    const invite = await owner.inviteDirectly(guest);
    const end = (person: Person, body = {}) =>
      statusOf(person.endDirectInvite(owner.vault, invite.id, body));
    expect(await end(guest, { replaceKey: true })).toBe('403 forbidden');
    expect(await end(guest)).toBe(204);
    expect(await end(guest)).toBe('404 not_found');
    expect((await owner.shared()).needsNewKey).toBe(false);
  });

  it('まちがえた人を招いたら、取り消して、鍵を入れ替えられる', async () => {
    const { owner, guest } = await invited();
    const invite = await owner.inviteDirectly(guest);
    expect(
      await statusOf(owner.endDirectInvite(owner.vault, invite.id, { replaceKey: true })),
    ).toBe(204);
    expect(await owner.shared()).toMatchObject({ needsNewKey: true, directInvites: [] });
    await owner.remove();
    expect(await owner.shared()).toMatchObject({ needsNewKey: false, keyVersion: 2 });
  });

  it('鍵を入れ替えると、生きている招待は消える', async () => {
    const { owner, guest, others } = await invited(3);
    const [friend] = others;
    if (!friend) throw new Error('unexpected');
    await admit(owner, friend);
    const invite = await owner.inviteDirectly(guest);
    const body = await guest.newAcceptance(owner);
    await owner.remove(friend);
    expect(await count('household_direct_invites')).toBe(0);
    expect(await statusOf(guest.sendAcceptance(owner.vault, invite.id, body))).toBe(
      '404 not_found',
    );
  });

  it('スイッチを切っている間は、招くことも受けることもできない。取り消すことと断ることはできる', async () => {
    const { owner, guest, server } = await invited();
    const invite = await owner.inviteDirectly(guest);
    const [again, body] = [await owner.newDirectInvite(guest), await guest.newAcceptance(owner)];
    server.env.HOUSEHOLD_ENABLED = 'false';
    expect(await statusOf(owner.sendDirectInvite(again))).toBe('404 not_found');
    expect(await statusOf(guest.sendAcceptance(owner.vault, invite.id, body))).toBe(
      '404 not_found',
    );
    expect(await statusOf(guest.endDirectInvite(owner.vault, invite.id))).toBe(204);
  });

  it('1 日の重さの上限で断る。受けるのは、数えてあるので断らない', async () => {
    const { owner, guest, others } = await invited(3, { HOUSEHOLD_DAILY_LIMIT: '14' });
    const [friend] = others;
    if (!friend) throw new Error('unexpected');
    // 3 人が作って 6、招いて 8
    const invite = await owner.inviteDirectly(guest);
    expect(await statusOf(owner.sendDirectInvite(await owner.newDirectInvite(friend)))).toBe(
      '429 daily_limit_reached',
    );
    expect(await accept(owner, guest, invite.id)).toBe(204);
  });
});

describe('人数', () => {
  it('1 つ前のコードが鍵を入れ替えて残した招待は、席を取らず、招き直しも止めない', async () => {
    const { owner, guest, others } = await invited(8);
    for (const person of others) await admit(owner, person);
    // 7 人いて、残った招待が 1 つ
    await owner.inviteDirectly(guest);
    await drizzle(env.DB).run(sql`UPDATE household_direct_invites SET key_version = 9`);
    expect((await owner.shared()).directInvites).toEqual([]);
    await owner.inviteDirectly(guest);
    expect((await owner.shared()).directInvites).toMatchObject([{ accountId: guest.id }]);
    await drizzle(env.DB).run(
      sql`UPDATE household_direct_invites SET key_version = 9, account_id = ${crypto.randomUUID()}`,
    );
    await owner.inviteDirectly(guest);
    expect(await count('household_direct_invites')).toBe(2);
  });

  it('生きている名前の招待も 8 人に入れる。リンクで招くときも、認めるときも同じ', async () => {
    const { owner, guest, others } = await invited(9);
    const [last, friend, ...rest] = others;
    if (!last || !friend) throw new Error('unexpected');
    for (const person of rest) await admit(owner, person);
    // 6 人いる
    const link = await owner.invite();
    await last.join(link);
    const invite = await owner.inviteDirectly(guest);
    await owner.inviteDirectly(friend);
    expect(await statusOf(owner.sendInvite(await owner.newInvite()))).toBe('409 household_full');
    expect(await statusOf(owner.sendApproval(link.id, await owner.newApproval(link.id)))).toBe(
      '409 household_full',
    );
    const more = { ...(await owner.newDirectInvite(guest)), accountId: last.id };
    expect(await statusOf(owner.sendDirectInvite(more))).toBe('409 household_full');
    expect(await accept(owner, guest, invite.id)).toBe(204);
  });

  it('招待中の人がリンクで申し込んでも、2 人には数えず、認めると名前の招待は消える', async () => {
    const { owner, guest, others } = await invited(8);
    for (const person of others) await admit(owner, person);
    const link = await owner.invite();
    await guest.join(link);
    await owner.inviteDirectly(guest);
    await owner.approve(link.id);
    expect(await count('household_direct_invites')).toBe(0);
    expect((await owner.shared()).members).toHaveLength(8);
  });
});

describe('同時に流す', () => {
  it.each([
    ['取り消す', 0],
    ['取り消す', 1],
    ['入れ替える', 0],
    ['入れ替える', 1],
  ] as const)('受けるのと%sのは、片方だけが通る (順 %i)', async (against, order) => {
    const { owner, guest, others } = await invited(3);
    const [friend] = others;
    if (!friend) throw new Error('unexpected');
    await admit(owner, friend);
    const invite = await owner.inviteDirectly(guest);
    const body = await guest.newAcceptance(owner);
    const removal = await owner.newRemoval(friend);
    const actions = [
      () => guest.sendAcceptance(owner.vault, invite.id, body),
      () =>
        against === '取り消す'
          ? owner.endDirectInvite(owner.vault, invite.id)
          : owner.sendRemoval(removal),
    ];
    if (order === 1) actions.reverse();
    const statuses = await Promise.all(actions.map(async (send) => (await send()).status));
    expect(statuses.filter((status) => status === 204)).toHaveLength(1);
    expect(await count('household_direct_invites')).toBe(0);
    const accepted = statuses[order] === 204;
    const { members, keyVersion } = await owner.shared();
    expect(members.some(({ accountId }) => accountId === guest.id)).toBe(accepted);
    expect(keyVersion).toBe(against === '入れ替える' && !accepted ? 2 : 1);
  });

  it('最後の 1 人の分を、2 つの招待で取り合っても、8 人を超えない', async () => {
    const { owner, guest, others } = await invited(9);
    const [friend, ...rest] = others;
    if (!friend) throw new Error('unexpected');
    for (const person of rest.slice(0, 5)) await admit(owner, person);
    // 6 人と 1 つの招待。残りは 1 人分
    await owner.inviteDirectly(guest);
    const link = await owner.invite();
    await friend.join(link);
    const spare = rest[5];
    if (!spare) throw new Error('unexpected');
    const [approval, direct] = [
      await owner.newApproval(link.id),
      await owner.newDirectInvite(spare),
    ];
    const statuses = await Promise.all([
      owner.sendApproval(link.id, approval).then(({ status }) => status),
      owner.sendDirectInvite(direct).then(({ status }) => status),
    ]);
    expect(statuses.sort()).toEqual([204, 409]);
  });
});

describe('控えと名簿', () => {
  it('相手の控えは、続きの版だけを受け取り、本人にだけ返す', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    expect((await owner.list()).contacts).toBeNull();
    const invite = await owner.invite();
    await guest.join(invite);
    const approval = await owner.newApproval(invite.id);
    const contacts = await owner.newContacts(guest);
    const send = (version: number) =>
      statusOf(owner.sendApproval(invite.id, { ...approval, contacts: { ...contacts, version } }));
    expect(await send(2)).toBe('409 household_changed');
    expect((await owner.list()).contacts).toBeNull();
    expect(await send(1)).toBe(204);
    expect((await owner.list()).contacts).toEqual(contacts);
    expect((await guest.list()).contacts).toBeNull();

    guest.vault = owner.vault;
    const own = await guest.newContacts(owner);
    const rewrap = await guest.newRewrap();
    expect(await statusOf(guest.rewrap({ ...rewrap, contacts: { ...own, version: 5 } }))).toBe(
      '409 household_changed',
    );
    expect(await statusOf(guest.rewrap({ ...rewrap, contacts: own }))).toBe(204);
    expect((await guest.list()).contacts).toEqual(own);
    expect(await count('account_contacts')).toBe(2);
  });

  it('50 人分の相手の控えと、いちばん長い控えも送れる', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    const invite = await owner.invite();
    await guest.join(invite);
    const [contacts, notes] = [16 * 1024, 4096].map((bytes) => {
      const content = new Uint8Array(bytes + 29).fill(1);
      return { version: 1, content: base64Url(content) };
    });
    if (!contacts || !notes) throw new Error('unexpected');
    const approval = { ...(await owner.newApproval(invite.id)), contacts };
    expect(await statusOf(owner.sendApproval(invite.id, approval))).toBe(204);
    guest.vault = owner.vault;
    const rewrap = { ...(await guest.newRewrap()), contacts };
    expect(await statusOf(guest.rewrap(rewrap))).toBe(204);
    const removal = await owner.newRemoval(guest);
    const { version } = removal.notes;
    const body = { ...removal, notes: { ...notes, version } };
    const padded = { ...body, padding: 'a'.repeat(40 * 1024) };
    expect(await statusOf(owner.sendRemoval(padded))).toBe('413 payload_too_large');
    expect(await statusOf(owner.sendRemoval(body))).toBe(204);
  });

  it('名簿は全員に返し、印は自分の分だけを返す', async () => {
    const { owner, guest, others } = await setUp(3);
    const [friend] = others;
    if (!friend) throw new Error('unexpected');
    await owner.create();
    expect((await owner.shared()).roster).toBeNull();
    await admit(owner, guest);
    const invite = await owner.invite();
    await friend.join(invite);
    const roster = await owner.newRoster(await friend.contact());
    const approval = await owner.newApproval(invite.id);
    const stale = { ...roster, version: 2 };
    expect(await statusOf(owner.sendApproval(invite.id, { ...approval, roster: stale }))).toBe(
      '409 household_changed',
    );
    expect(await statusOf(owner.sendApproval(invite.id, { ...approval, roster }))).toBe(204);
    friend.vault = owner.vault;
    const { version, content } = roster;
    const common = { version, content, term: 1, keyVersion: 1 };
    expect((await owner.shared()).roster).toEqual({ ...common, seal: null });
    for (const person of [guest, friend]) {
      const seal = roster.seals.find(({ accountId }) => accountId === person.id)?.seal;
      expect(seal).toBeDefined();
      expect((await person.shared()).roster).toEqual({ ...common, seal });
    }
    // 名簿を送らない 1 つ前の画面で入れ替えても、版は分かる
    await owner.remove(friend);
    expect((await owner.shared()).roster).toMatchObject({ version, keyVersion: 1 });
    expect((await owner.newRoster()).version).toBe(version + 1);
  });

  it('アカウントが消えると、招いたものも、届いたものも消える', async () => {
    const { owner, guest, others } = await invited(3);
    const [friend] = others;
    if (!friend) throw new Error('unexpected');
    await owner.inviteDirectly(guest);
    await guest.inviteDirectly(friend);
    await friend.inviteDirectly(owner);
    await drizzle(env.DB).batch(
      leaveAllHouseholds(env.DB, DEPARTURE_ACCESS, sql`SELECT ${guest.id}`, 1),
    );
    const left = await env.DB.prepare('SELECT account_id FROM household_direct_invites').all();
    expect(left.results).toEqual([{ account_id: owner.id }]);
  });

  it('入っていない人には、どの経路も、ないのと同じ', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    expect(await statusOf(guest.browser.post(directInvitesOf(owner.vault), {}))).toBe(
      '400 invalid_request',
    );
    expect(await statusOf(guest.browser.post(directInvitesOf('x'), {}))).toBe('404 not_found');
    expect(await statusOf(guest.delete(`${invitesOf(owner.vault)}/${crypto.randomUUID()}`))).toBe(
      '404 not_found',
    );
    expect(await statusOf(guest.browser.get(`${SHARED}/${owner.vault}/events`))).toBe(
      '404 not_found',
    );
  });
});
