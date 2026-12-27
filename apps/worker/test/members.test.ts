// 外す・抜ける・なくす・権限・名前。docs/stage-5.md の「鍵の入れ替え」「権限を変える」「できごとごと」
import type { MemberRole } from '@torisetsu/domain/household';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { count, expectError } from './support/client.ts';
import { expectCovered, Files } from './support/files.ts';
import { admit, type Person, setUp, SHARED } from './support/household.ts';
import { expectExactUsage, Library } from './support/library.ts';

const libraryOf = (person: Person, vault = person.vault) => new Library(person.browser, vault);

/** オーナーと、認めた人たち */
async function vaultOf(people: number, role: MemberRole = 'edit') {
  const made = await setUp(people);
  const { owner, guest, others } = made;
  await owner.create();
  for (const person of [guest, ...others]) {
    // 参加した順が決まるように、時計を進める
    made.server.time += 1_000;
    await admit(owner, person, role);
  }
  made.server.time += 1_000;
  const [third, ...rest] = others;
  return { ...made, third: third as Person, rest };
}

const ownersOf = async (table: 'products' | 'files') =>
  (
    await env.DB.prepare(`SELECT DISTINCT created_by FROM ${table}`).all<{ created_by: string }>()
  ).results.map((row) => row.created_by);

describe('外して、鍵を入れ替える', () => {
  it('外した人は何も受け取れず、残った人は新しい鍵で開け、前の鍵もたどれる', async () => {
    const { owner, guest, third } = await vaultOf(3);
    const [before, invite] = [await owner.vaultKey(), await owner.invite()];
    await env.DB.prepare(
      "INSERT INTO vault_key_wraps VALUES ('agent', 'token', ?, 1, 'x', 0), ('agent', 'token', ?, 1, 'x', 0)",
    )
      .bind(owner.vault, owner.account.request.vault.id)
      .run();
    await owner.remove(guest);

    const { households, ended } = await guest.list();
    expect(households).toEqual([]);
    expect(ended).toMatchObject([{ id: owner.vault, reason: 'removed' }]);
    expect((await libraryOf(guest, owner.vault).put(crypto.randomUUID(), 0)).status).toBe(404);
    expect(await count('vault_key_wraps', `holder_id = '${guest.id}' AND holder_kind <> 'account'`))
      .toBe(0); // prettier-ignore

    const [mine, theirs] = [await owner.vaultKey(), await third.vaultKey()];
    expect(theirs).toEqual(mine);
    expect(mine).not.toEqual(before);
    expect(await third.oldKey(1)).toEqual(before);
    expect(await owner.shared()).toMatchObject({
      keyVersion: 2,
      name: { keyVersion: 2, version: 2 },
      invites: [],
      left: [],
      needsNewKey: false,
    });
    expect((await third.shared()).members.map(({ name }) => name.keyVersion)).toEqual([2, 2]);
    // 前の版の包みは、エージェントの分も消える。自分だけの保管庫のものは残る
    expect(await count('vault_key_wraps', `vault_id = '${owner.vault}' AND key_version = 1`)).toBe(
      0,
    );
    expect(await count('vault_key_wraps', "holder_kind = 'agent'")).toBe(1);
    // 新しい鍵の版で書け、前の版では断る
    await expectError(await libraryOf(third).put(crypto.randomUUID(), 0), 409, 'vault_key_changed');
    await libraryOf(third).add({ keyVersion: 2 });
    // 前の招待は使えない
    await expectError(await owner.openInvite(invite.lookup), 404, 'not_found');
    expect(await third.events()).toMatchObject([
      { kind: 'removed', accountId: guest.id, keyVersion: 2 },
      { kind: 'joined', accountId: third.id },
    ]);
  });

  it('何度入れ替えても、はじめの鍵までたどれる', async () => {
    const { owner, guest, third, rest } = await vaultOf(4);
    const first = await owner.vaultKey();
    await owner.remove(guest);
    const second = await third.vaultKey();
    await owner.remove(...rest);
    expect((await third.shared()).previousKeys.map(({ previousVersion: v }) => v)).toEqual([1, 2]);
    expect(await third.oldKey(2)).toEqual(second);
    expect(await third.oldKey(1)).toEqual(first);
    // 包み直した後も開ける
    const wrapped = await third.vaultKey();
    expect((await third.rewrap(await third.newRewrap())).status).toBe(204);
    expect(await third.vaultKey()).toEqual(wrapped);
  });

  it('応答が届かずに送り直しても、1 回だけ書く。2 台で同時に外すと、後のほうを断る', async () => {
    const { owner, guest, third } = await vaultOf(3);
    const [first, second] = [await owner.newRemoval(guest), await owner.newRemoval(third)];
    expect((await owner.sendRemoval(first)).status).toBe(204);
    expect((await owner.sendRemoval(first)).status).toBe(204);
    await expectError(await owner.sendRemoval(second), 409, 'vault_key_changed');
    expect(await owner.shared()).toMatchObject({ keyVersion: 2, members: [{}, {}] });
    expect(await count('household_events', "kind = 'removed'")).toBe(1);
  });

  it('認めるのと重なったら、人の並びが違うので断る', async () => {
    const { owner, guest, others } = await setUp(3);
    const [late] = others as [Person];
    await owner.create();
    await admit(owner, guest);
    const removal = await owner.newRemoval(guest);
    await admit(owner, late);
    const refused = { ...removal, notes: (await owner.newRemoval(guest)).notes };
    await expectError(await owner.sendRemoval(refused), 409, 'household_changed');
    expect(await owner.shared()).toMatchObject({ keyVersion: 1, members: [{}, {}, {}] });
  });

  it('外す人も理由もない入れ替え・並びの違い・版の違い・証しのないものを断り、何も変えない', async () => {
    const { owner, guest, third } = await vaultOf(3);
    const good = await owner.newRemoval(guest);
    const [kept] = good.members;
    if (!kept) throw new Error('unexpected');
    const wrong: [unknown, number, string][] = [
      [await owner.newRemoval(), 409, 'household_changed'],
      [{ ...good, members: [] }, 409, 'household_changed'],
      [{ ...good, removed: [] }, 409, 'household_changed'],
      [{ ...good, members: [kept, kept] }, 400, 'invalid_request'],
      [{ ...good, members: [{ ...kept, accountId: guest.id }] }, 400, 'invalid_request'],
      [{ ...good, members: [{ ...kept, accountId: owner.id }] }, 409, 'household_changed'],
      [
        { ...good, members: [...good.members, { ...kept, accountId: crypto.randomUUID() }] },
        409,
        'household_changed',
      ],
      [{ ...good, nextKeyVersion: 3 }, 409, 'household_changed'],
      [{ ...good, name: { ...good.name, version: 3 } }, 409, 'household_changed'],
      [{ ...good, memberName: { ...good.memberName, version: 1 } }, 409, 'household_changed'],
      [{ ...good, notes: { ...good.notes, version: 9 } }, 409, 'household_changed'],
      [{ ...good, authKey: guest.authKey }, 403, 'proof_rejected'],
    ];
    for (const [body, status, error] of wrong) {
      await expectError(await owner.sendRemoval(body), status, error);
    }
    const asMember = { ...good, authKey: third.authKey };
    await expectError(await third.sendRemoval(asMember), 403, 'forbidden');
    expect(await owner.shared()).toMatchObject({ keyVersion: 1, members: [{}, {}, {}] });
    expect((await owner.sendRemoval(good)).status).toBe(204);
  });

  it('スイッチが切でも、1 日の上限に達していても、外せて、抜けられて、下げられる', async () => {
    const { server, owner, guest, third, rest } = await vaultOf(4);
    Object.assign(server.env, { HOUSEHOLD_ENABLED: 'false', HOUSEHOLD_DAILY_LIMIT: '1' });
    await owner.setRole(third, 'view');
    await expectError(
      await owner.sendRole(third, await owner.newRole(third, 'edit')),
      404,
      'not_found',
    );
    await owner.remove(guest);
    const [last] = rest as [Person];
    expect((await last.leave({ event: null })).status).toBe(204);
    await owner.remove();
    expect((await owner.shared()).members).toHaveLength(2);
  });

  it('入れたものはオーナーの分に数え直し、変更の番号も全体の量も変えない', async () => {
    const { owner, guest, third } = await vaultOf(3);
    const library = libraryOf(guest);
    const files = new Files(library);
    const attached = await files.upload(500);
    const product = await library.add({ fileIds: [attached] });
    await files.register(crypto.randomUUID(), 300);
    const detached = await files.upload(200);
    await library.write(product, 1, { fileIds: [attached, detached] });
    await library.write(product, 2, { fileIds: [attached] });
    await files.remove(detached);
    await libraryOf(third).add();
    // 自分だけの保管庫の分は、本人に残る
    await libraryOf(guest, guest.account.request.vault.id).add();
    const [before, records, stored] = [
      await owner.shared(),
      await expectExactUsage(),
      await expectCovered(),
    ];
    await owner.remove(guest);
    expect((await owner.shared()).latestChange).toBe(before.latestChange);
    expect(await expectExactUsage()).toBe(records);
    expect(await expectCovered()).toBe(stored);
    expect(await ownersOf('files')).toEqual([owner.id]);
    expect((await ownersOf('products')).sort()).toEqual([owner.id, guest.id, third.id].sort());
  });

  it('招き直した人の控えと名札は、前の続きの版になる', async () => {
    const { server, owner, guest } = await vaultOf(2);
    await owner.remove(guest);
    server.time += 1_000;
    const { approval, request } = await admit(owner, guest, 'view');
    expect([approval.memberName.version, request.notes.version]).toEqual([2, 2]);
    expect((await guest.list()).ended).toEqual([]);
    expect(await guest.vaultKey()).toEqual(await owner.vaultKey());
    expect((await owner.shared()).members[1]).toMatchObject({ role: 'view' });
  });
});

describe('抜ける', () => {
  it('その場で外れ、オーナーに、入れ替えが要ることと、だれが抜けたかを返す', async () => {
    const { owner, guest, third } = await vaultOf(3);
    await libraryOf(guest).add();
    const body = await guest.newLeave();
    expect((await guest.leave(body)).status).toBe(204);
    expect((await guest.leave(body)).status).toBe(204);
    expect((await guest.list()).ended).toMatchObject([{ id: owner.vault, reason: 'left' }]);
    expect(
      await count('vault_key_wraps', `holder_id = '${guest.id}' AND holder_kind = 'member'`),
    ).toBe(0);
    expect(await owner.shared()).toMatchObject({
      needsNewKey: true,
      keyVersion: 1,
      left: [{ accountId: guest.id }],
    });
    expect(await third.shared()).toMatchObject({ needsNewKey: true, left: [] });
    expect((await third.events())[0]).toMatchObject({ kind: 'left', accountId: guest.id });
    expect(await ownersOf('products')).toEqual([owner.id]);
    await expectExactUsage();
    // 入れ替えるまでの間も、読み書きは止めない
    await libraryOf(third).add();
    await owner.remove();
    expect(await owner.shared()).toMatchObject({ needsNewKey: false, keyVersion: 2, left: [] });
    await expectError(await owner.sendRemoval(await owner.newRemoval()), 409, 'household_changed');
  });

  it('オーナーは抜けられず、入っていない人には、ないのと同じ', async () => {
    const { owner, guest, others } = await setUp(3);
    const [stranger] = others as [Person];
    await owner.create();
    await admit(owner, guest);
    await expectError(await owner.leave({ event: null }), 403, 'forbidden');
    await expectError(await stranger.leave({ event: null }, owner.vault), 404, 'not_found');
    await owner.remove(guest);
    await expectError(await guest.leave({ event: null }), 404, 'not_found');
  });

  it('オーナーのいない保管庫で最後の 1 人が抜けると、保管庫も使用量も消える', async () => {
    const { owner, guest, third } = await vaultOf(3);
    await libraryOf(owner).add();
    await env.DB.prepare('UPDATE households SET manager_id = NULL').run();
    expect((await owner.leave(await owner.newLeave())).status).toBe(204);
    // いちばん先に参加した、編集できる人の分になる
    expect(await ownersOf('products')).toEqual([guest.id]);
    await env.DB.prepare("UPDATE household_members SET role = 'view' WHERE account_id = ?")
      .bind(guest.id)
      .run();
    expect((await guest.leave({ event: null })).status).toBe(204);
    expect(await ownersOf('products')).toEqual([third.id]);
    expect((await third.leave(await third.newLeave())).status).toBe(204);
    expect(await count('vaults', "kind = 'household'")).toBe(0);
    expect(await count('products')).toBe(0);
    expect(await count('households', 'ended_at IS NOT NULL')).toBe(1);
    expect(await expectExactUsage()).toBe(0);
    expect((await third.list()).ended).toMatchObject([{ reason: 'left' }]);
  });
});

describe('権限を変える', () => {
  it('次の要求から効き、知らせが付く。同じ値なら何も書かない', async () => {
    const { owner, guest } = await vaultOf(2);
    await libraryOf(guest).add();
    const lower = await owner.newRole(guest, 'view');
    expect((await owner.sendRole(guest, lower)).status).toBe(204);
    expect((await owner.sendRole(guest, lower)).status).toBe(204);
    await expectError(await libraryOf(guest).put(crypto.randomUUID(), 0), 403, 'view_only');
    expect((await libraryOf(guest).page()).products).toHaveLength(1);
    await owner.setRole(guest, 'edit');
    await libraryOf(guest).add();
    expect((await guest.events()).map(({ kind }) => kind)).toEqual([
      'role-changed',
      'role-changed',
      'joined',
    ]);
  });

  it('上げるには証しが要り、メンバーは自分の権限も、ほかの人の権限も変えられない', async () => {
    const { owner, guest, third } = await vaultOf(3, 'view');
    const raise = await owner.newRole(guest, 'edit');
    const unproven = { role: raise.role, event: raise.event };
    await expectError(await owner.sendRole(guest, unproven), 400, 'invalid_request');
    await expectError(
      await owner.sendRole(guest, { ...raise, authKey: guest.authKey }),
      403,
      'proof_rejected',
    );
    for (const target of [guest, third, owner]) {
      const body = { ...raise, authKey: guest.authKey };
      await expectError(await guest.sendRole(target, body), 403, 'forbidden');
      await expectError(
        await guest.sendRole(target, { role: 'view', event: raise.event }),
        403,
        'forbidden',
      );
    }
    // オーナー自身にはできることの欄がない
    await expectError(
      await owner.sendRole(owner, { role: 'view', event: raise.event }),
      404,
      'not_found',
    );
    expect((await guest.shared()).members.map(({ role }) => role)).toEqual([
      'edit',
      'view',
      'view',
    ]);
  });
});

describe('名前を変える', () => {
  it('保管庫の名前はオーナーだけが、名札は本人だけが、版を 1 つ進めて変える', async () => {
    const { owner, guest } = await vaultOf(2);
    const home = await owner.newRename('household', '架空の家');
    expect((await owner.sendRename('household', home)).status).toBe(204);
    expect((await owner.sendRename('household', home)).status).toBe(204);
    const tag = await guest.newRename('household-member', '新しい名前');
    expect((await guest.sendRename('household-member', tag)).status).toBe(204);
    expect(await owner.shared()).toMatchObject({
      name: { version: 2, content: home.name.content },
      members: [{ name: { version: 1 } }, { name: { version: 2, content: tag.name.content } }],
    });
    await expectError(await guest.sendRename('household', home), 403, 'forbidden');
    const stale = { ...home, name: { ...tag.name, version: 2 } };
    await expectError(await owner.sendRename('household', stale), 409, 'household_changed');
  });

  it('前の鍵の名前は、入れ替えた後に入らない', async () => {
    const { owner, guest, third } = await vaultOf(3);
    const [home, tag] = [
      await owner.newRename('household', '架空の家'),
      await third.newRename('household-member', '新しい名前'),
    ];
    await owner.remove(guest);
    const newer = { ...home, name: { ...home.name, version: 3 } };
    await expectError(await owner.sendRename('household', newer), 409, 'vault_key_changed');
    const newerTag = { ...tag, name: { ...tag.name, version: 3 } };
    await expectError(
      await third.sendRename('household-member', newerTag),
      409,
      'vault_key_changed',
    );
  });

  it('1 日の上限に数える', async () => {
    const { server, owner } = await vaultOf(2);
    Object.assign(server.env, { HOUSEHOLD_DAILY_LIMIT: '1' });
    const home = await owner.newRename('household', '架空の家');
    await expectError(await owner.sendRename('household', home), 429, 'daily_limit_reached');
  });
});

describe('なくす', () => {
  it('ほかの人か中身が残っていれば断り、「消したもの」だけなら、使用量も引いて消す', async () => {
    const { owner, guest } = await vaultOf(2);
    const library = libraryOf(owner);
    const product = await library.add();
    await expectError(await owner.disband(), 409, 'household_has_members');
    await owner.remove(guest);
    await expectError(await owner.disband(), 409, 'household_not_empty');
    await library.write(product, 1, { deleted: true, keyVersion: 2 });
    const mine = await libraryOf(owner, owner.account.request.vault.id).add();
    expect((await owner.disband()).status).toBe(204);
    expect((await owner.disband()).status).toBe(204);
    expect(await count('vaults', "kind = 'household'")).toBe(0);
    expect(await count('vault_key_wraps', "holder_kind <> 'account'")).toBe(0);
    expect(await count('products')).toBe(1);
    expect(mine).toBeTruthy();
    await expectExactUsage();
    expect((await owner.list()).ended).toMatchObject([{ id: owner.vault, reason: 'disbanded' }]);
    expect((await guest.list()).ended).toMatchObject([{ id: owner.vault, reason: 'removed' }]);
  });

  it('オーナーのほかはなくせず、証しも要る', async () => {
    const { owner, guest } = await vaultOf(2);
    await expectError(await guest.disband(), 403, 'forbidden');
    const wrong = await owner.delete(`${SHARED}/${owner.vault}`, { authKey: guest.authKey });
    await expectError(wrong, 403, 'proof_rejected');
    await expectError(await guest.disband(crypto.randomUUID()), 404, 'not_found');
  });
});

describe('確かめ直しを待つ間', () => {
  /** D1 を前の時点に戻した後に、運営者が付ける印 */
  const restore = (floor: number) =>
    env.DB.prepare('UPDATE households SET check_due = 1, version_floor = ?').bind(floor).run();

  it('オーナーのほかは、読むことも書くこともできず、外れたとも言わない', async () => {
    const { owner, guest } = await vaultOf(2);
    await libraryOf(guest).add();
    await restore(2000);
    const { households, ended } = await guest.list();
    expect(ended).toEqual([]);
    expect(households).toMatchObject([{ needsCheck: true, keyWrap: null, previousKeys: [] }]);
    const library = libraryOf(guest);
    expect((await library.put(crypto.randomUUID(), 0)).status).toBe(404);
    expect(
      (await guest.browser.get(`/api/library/vaults/${guest.vault}/products?after=0`)).status,
    ).toBe(404);
    expect((await guest.browser.get(`${SHARED}/${guest.vault}/events`)).status).toBe(404);
    expect((await guest.sendRename('household-member', {
      keyVersion: 1,
      name: { version: 2001, content: `AQ${'A'.repeat(40)}` },
    })).status).toBe(404); // prettier-ignore
    // オーナーは読める。確かめ直すまで、戻った鍵を新しい人に渡さない
    expect((await libraryOf(owner).page()).products).toHaveLength(1);
    await expectError(await owner.sendInvite(await owner.newInvite()), 409, 'household_changed');
    // 抜けることはできる
    expect((await guest.leave({ event: null })).status).toBe(204);
  });

  it('確かめ直すと、どの版も下限より大きくなり、残した人がまた開ける', async () => {
    const { owner, guest, third } = await vaultOf(3);
    await restore(2000);
    const old = { ...(await owner.newRemoval(guest)), nextKeyVersion: 2 };
    await expectError(await owner.sendRemoval(old), 409, 'household_changed');
    await owner.remove(guest);
    expect(await third.shared()).toMatchObject({
      needsCheck: false,
      keyVersion: 2001,
      name: { version: 2001 },
      members: [{ name: { version: 2001 } }, { name: { version: 2001 } }],
      previousKeys: [{ keyVersion: 2001, previousVersion: 1 }],
    });
    expect(await third.vaultKey()).toEqual(await owner.vaultKey());
    expect((await third.rewrap(await third.newRewrap())).status).toBe(204);
    expect((await third.shared()).notes.version).toBe(2001);
    expect((await owner.shared()).notes.version).toBe(2001);
  });
});
