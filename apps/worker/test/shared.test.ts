// 1 人が、いくつもの共有の保管庫に入る (docs/stage-5.md の「参加」「権限」「上限」)
import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { base64Url, Browser, count, dump, expectError } from './support/client.ts';
import { Files } from './support/files.ts';
import { Library, recordOf } from './support/library.ts';
import { beforeWrite } from './support/mcp.ts';
import { DAY, runDaily } from './support/reset.ts';
import {
  admit,
  emailOf,
  invitesOf,
  setUp,
  SHARED,
  type MadeInvite,
  type Person,
} from './support/household.ts';

const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();
const NOT_FOUND = [404, { error: 'not_found' }];
const answer = async (response: Response) => [response.status, await response.json()];
const statuses = (responses: Response[]) => responses.map(({ status }) => status).sort();

/** 終わったことにする。外す操作は 5-7 で足す */
const end = (person: Person, vault = person.vault) =>
  run(
    'UPDATE household_members SET ended_at = 7 WHERE vault_id = ? AND account_id = ?',
    vault,
    person.id,
  );
const setRole = (person: Person, role: 'view' | 'edit') =>
  run('UPDATE household_members SET role = ? WHERE account_id = ?', role, person.id);

const roleOf = async (person: Person) =>
  (await person.shared()).members.find(({ accountId }) => accountId === person.id)?.role;

/** 名前の暗号文の形をしたもの */
const NAME = `AQ${'A'.repeat(40)}`;

/** 後から参加した保管庫を、行だけで足す */
async function joinMany(person: Person, vaults: number, owner: string | null = null) {
  await env.DB.batch(
    Array.from({ length: vaults }, () => crypto.randomUUID()).flatMap((id) => [
      env.DB.prepare("INSERT INTO vaults VALUES (?, 'household', 1, 0, NULL, 0)").bind(id),
      env.DB.prepare(
        'INSERT INTO households VALUES (?, ?, 1, ?, 1, 1, 0, 0, 0, 0, NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)',
      ).bind(id, owner, NAME),
      env.DB.prepare(
        "INSERT INTO household_members VALUES (?1, ?2, ?3, 1, 1, ?3, 1, 1, 9e15, NULL, 'edit', NULL, 0)",
      ).bind(id, person.id, NAME),
    ]),
  );
}

describe('いくつもの保管庫', () => {
  it('作る・招く・参加するが通り、入っているもののすべてが返る', async () => {
    const { server, owner, guest } = await setUp();
    expect(await owner.list()).toEqual({
      enabled: true,
      households: [],
      received: [],
      contacts: null,
      ended: [],
    });
    const first = await owner.create();
    const invite = await owner.invite('view');
    expect(await guest.opened(invite.lookup)).toMatchObject({
      householdId: first.id,
      managerId: owner.id,
      role: 'view',
      members: 1,
      requested: false,
    });
    await guest.join(invite);
    // 申し込んだだけでは、保管庫があることも返さない
    expect((await guest.list()).households).toEqual([]);
    expect((await owner.shared()).invites).toMatchObject([
      { id: invite.id, role: 'view', request: { accountId: guest.id, nameVersion: 0 } },
    ]);
    server.time += 1_000;
    await owner.approve(invite.id);
    guest.vault = first.id;
    expect(base64Url(await guest.vaultKey())).toBe(base64Url(await owner.vaultKey()));

    server.time += 1_000;
    const second = await guest.create();
    server.time += 1_000;
    const third = await owner.create();
    expect((await owner.list()).households.map(({ id }) => id)).toEqual([first.id, third.id]);
    const { households } = await guest.list();
    expect(households).toMatchObject([
      {
        id: first.id,
        managerId: owner.id,
        term: 1,
        keyWrap: { kind: 'member' },
        members: [
          { accountId: owner.id, role: 'edit' },
          { accountId: guest.id, role: 'view' },
        ],
        invites: [],
      },
      {
        id: second.id,
        managerId: guest.id,
        keyWrap: { kind: 'shared', wrap: second.keyWrap },
        members: [{ accountId: guest.id }],
      },
    ]);
    expect(await guest.events(0, first.id)).toMatchObject([
      { kind: 'joined', accountId: guest.id },
    ]);
    expect(await guest.events(server.time, first.id)).toEqual([]);
    expect(await guest.events(0, second.id)).toEqual([]);
  });

  it('いちばん新しい変更の番号と、記録の数が返る', async () => {
    const { owner } = await setUp();
    const { id } = await owner.create();
    expect(await owner.shared()).toMatchObject({ latestChange: 0, products: 0 });
    const library = new Library(owner.browser, id);
    const product = await library.add();
    await library.add();
    await library.write(product, 1, { deleted: true });
    expect(await owner.shared()).toMatchObject({ latestChange: 3, products: 2 });
    await library.purge(product, 2);
    expect(await owner.shared()).toMatchObject({ latestChange: 4, products: 1 });
  });

  it('片方で外されても、もう片方は使え、外れたことがはっきり返る', async () => {
    const { owner, guest, others } = await setUp(3);
    const [other] = others;
    if (!other) throw new Error('unexpected');
    await owner.create();
    await other.create();
    await admit(owner, guest);
    await admit(other, guest);
    await end(guest, owner.vault);
    const { households, ended } = await guest.list();
    expect(households.map(({ id }) => id)).toEqual([other.vault]);
    expect(ended).toEqual([{ id: owner.vault, endedAt: 7, reason: null }]);
    const [gone, kept] = [owner, other].map(({ vault }) => new Library(guest.browser, vault));
    expect((await gone?.put(crypto.randomUUID(), 0))?.status).toBe(404);
    await kept?.add();
    // 残った人の一覧からも消える
    expect((await owner.shared()).members).toHaveLength(1);
  });

  it('入っていない保管庫は、どの操作でも、ないものと同じ', async () => {
    const { owner, guest, others } = await setUp(3);
    const [applicant] = others;
    if (!applicant) throw new Error('unexpected');
    await owner.create();
    await guest.create();
    const invite = await owner.invite();
    await applicant.join(invite);
    const approval = { ...(await owner.newApproval(invite.id)), authKey: guest.authKey };
    const mine = { ...(await guest.newInvite()).body };
    const rewrap = await guest.newRewrap();
    const before = await dump();
    for (const vault of [owner.vault, crypto.randomUUID(), 'x']) {
      for (const response of [
        await guest.browser.get(`${SHARED}/${vault}/events`),
        await guest.put(`${SHARED}/${vault}/wrap`, rewrap),
        await guest.browser.post(invitesOf(vault), mine),
        await guest.delete(`${invitesOf(vault)}/${invite.id}`),
        await guest.browser.post(`${invitesOf(vault)}/${invite.id}/approve`, approval),
      ]) {
        expect(await answer(response)).toEqual(NOT_FOUND);
      }
    }
    // 自分の保管庫の名前で、ほかの保管庫の招待を触れない
    expect((await guest.delete(`${invitesOf(guest.vault)}/${invite.id}`)).status).toBe(404);
    expect((await guest.sendApproval(invite.id, approval)).status).toBe(404);
    expect(await dump()).toBe(before);
  });

  it('1 つの保管庫のメンバーでも、ほかの保管庫のオーナーでも、オーナーだけの操作はできない', async () => {
    const { owner, guest, others } = await setUp(3);
    const [applicant] = others;
    if (!applicant) throw new Error('unexpected');
    await owner.create();
    await guest.create();
    await admit(owner, guest);
    const invite = await owner.invite();
    await applicant.join(invite);
    const approval = { ...(await owner.newApproval(invite.id)), authKey: guest.authKey };
    const made = await owner.newInvite();
    const next = { ...made, body: { ...made.body, authKey: guest.authKey } };
    const before = await dump();
    for (const response of [
      await guest.sendInvite(next),
      await guest.cancel(invite),
      await guest.sendApproval(invite.id, approval),
    ]) {
      await expectError(response, 403, 'forbidden');
    }
    expect(await dump()).toBe(before);
    expect((await guest.shared()).invites).toEqual([]);
  });
});

describe('包み直す', () => {
  it('届いた包みが自分の包みに替わり、控えも新しくなる。送り直しは成功にし、書かない', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    await admit(owner, guest);
    const key = base64Url(await guest.vaultKey());
    const body = await guest.newRewrap();
    const { notes } = body;
    await expectError(
      await guest.rewrap({ ...body, authKey: owner.authKey }),
      403,
      'proof_rejected',
    );
    await expectError(await guest.rewrap({ ...body, keyVersion: 2 }), 409, 'vault_key_changed');
    for (const changed of [
      { ...notes, version: 1 },
      { ...notes, version: 3 },
      { ...notes, term: 2 },
    ]) {
      const response = await guest.rewrap({ ...body, notes: changed });
      await expectError(response, 409, 'household_changed');
    }
    await expectError(await guest.rewrap({ ...body, notes: undefined }), 400, 'invalid_request');
    expect((await guest.shared()).keyWrap?.kind).toBe('member');

    expect((await guest.rewrap(body)).status).toBe(204);
    expect(await guest.shared()).toMatchObject({
      keyWrap: { kind: 'shared', wrap: body.keyWrap },
      notes,
    });
    expect(base64Url(await guest.vaultKey())).toBe(key);
    expect(await count('vault_key_wraps', "holder_kind = 'member'")).toBe(0);
    const before = await dump();
    expect((await guest.rewrap(body)).status).toBe(204);
    expect((await guest.rewrap(await guest.newRewrap())).status).toBe(204);
    expect((await owner.rewrap(await owner.newRewrap())).status).toBe(204);
    expect(await dump()).toBe(before);
  });

  it('自分の包みと届いた包みの両方があっても、証しがなければ、届いた包みを消さない', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    await admit(owner, guest);
    const body = await guest.newRewrap();
    expect((await guest.rewrap(body)).status).toBe(204);
    await run(
      "INSERT INTO vault_key_wraps SELECT 'member', holder_id, vault_id, key_version, wrap, 0 FROM vault_key_wraps WHERE holder_kind = 'shared' AND holder_id = ?",
      guest.id,
    );
    const before = await dump();
    const unproven = await guest.rewrap({ ...body, authKey: owner.authKey });
    await expectError(unproven, 403, 'proof_rejected');
    expect(await dump()).toBe(before);
  });

  it('控えの代がいまの代より古ければ、包みがそろっていても書き直せる', async () => {
    const { owner } = await setUp();
    await owner.create();
    await run('UPDATE households SET term = 2');
    const body = await owner.newRewrap();
    expect(body.notes).toMatchObject({ version: 2, term: 2 });
    expect((await owner.rewrap(body)).status).toBe(204);
    expect((await owner.shared()).notes).toEqual(body.notes);
    const before = await dump();
    expect((await owner.rewrap(await owner.newRewrap())).status).toBe(204);
    expect(await dump()).toBe(before);
  });

  it('届いた包みがない人は、包みを足せない。ほかの保管庫も見えなくならない', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    await admit(owner, guest);
    const body = await guest.newRewrap();
    const own = await guest.create();
    guest.vault = owner.vault;
    await run("DELETE FROM vault_key_wraps WHERE holder_kind = 'member'");
    await expectError(await guest.rewrap(body), 404, 'not_found');
    expect((await guest.shared()).keyWrap).toBeNull();
    expect((await guest.shared(own.id)).keyWrap?.kind).toBe('shared');
  });
});

describe('同じ値の招待を作り直させない', () => {
  it('使った・取り消した・切れて消えた値では、だれも招けない', async () => {
    const { server, owner, guest, others } = await setUp(3);
    const [rival] = others;
    if (!rival) throw new Error('unexpected');
    await owner.create();
    await rival.create();
    const { invite: used } = await admit(owner, guest);
    const cancelled = await owner.invite();
    expect((await owner.cancel(cancelled)).status).toBe(204);
    const expired = await owner.invite();
    server.time += 7 * DAY;
    await runDaily(server);
    expect(await count('household_invites')).toBe(0);
    expect(await count('household_invite_lookups')).toBe(3);
    const before = await dump();
    for (const { lookup, body } of [used, cancelled, expired]) {
      // 同じ人の送り直しでも、生き返らせない
      await expectError(
        await owner.browser.post(invitesOf(owner.vault), body),
        400,
        'invalid_request',
      );
      const made = await rival.newInvite();
      const stolen: MadeInvite = { ...made, body: { ...made.body, lookup } };
      await expectError(await rival.sendInvite(stolen), 400, 'invalid_request');
    }
    expect(await dump()).toBe(before);
  });

  it('生きている招待の、同じ内容の送り直しは成功にする。できることが違えば断る', async () => {
    const { owner } = await setUp();
    await owner.create();
    const invite = await owner.invite('view');
    const before = await dump();
    expect((await owner.sendInvite(invite)).status).toBe(204);
    const raised = { ...invite, body: { ...invite.body, role: 'edit' as const } };
    await expectError(await owner.sendInvite(raised), 400, 'invalid_request');
    expect(await dump()).toBe(before);
  });
});

/** 「見るだけ」の `viewer` が入った保管庫。記録が 2 つ (1 つは消したもの) と、ファイルがある */
async function withViewer() {
  const { server, owner, guest: viewer } = await setUp();
  const { id } = await owner.create();
  const library = new Library(owner.browser, id);
  const files = new Files(library);
  const [attached, detached] = [await files.upload(), await files.upload()];
  const product = await library.add({ fileIds: [attached, detached] });
  await library.write(product, 1, { fileIds: [attached] });
  const deleted = await library.add();
  await library.write(deleted, 1, { deleted: true });
  await admit(owner, viewer, 'view');
  const theirs = new Library(viewer.browser, id);
  return {
    ...{ server, owner, viewer, product, deleted, attached, detached },
    library: theirs,
    files: new Files(theirs),
  };
}

describe('見るだけの人', () => {
  it('見ることはでき、書くことはどれも view_only で断り、1 行も書かない', async () => {
    const { viewer, library, files, product, deleted, attached, detached } = await withViewer();
    // 「編集できる」だったときに、送りかけたファイル
    await setRole(viewer, 'edit');
    const waiting = crypto.randomUUID();
    expect((await files.register(waiting, 100)).status).toBe(204);
    await setRole(viewer, 'view');
    expect((await library.page()).products).toHaveLength(2);
    expect((await files.read(attached)).status).toBe(200);

    const before = await dump();
    for (const response of [
      await library.put(crypto.randomUUID(), 0),
      await library.put(product, 2, { fileIds: [attached] }),
      await library.put(product, 2, { fileIds: [] }),
      await library.put(product, 2, { deleted: true, fileIds: [attached] }),
      await library.put(deleted, 2),
      await library.purge(deleted, 2),
      await files.register(crypto.randomUUID(), 100),
      await files.register(waiting, 100),
      await files.put(waiting, 0, new Uint8Array(100)),
      await files.remove(waiting),
      await files.remove(detached),
    ]) {
      await expectError(response, 403, 'view_only');
    }
    expect(await dump()).toBe(before);
    // 自分だけの保管庫には書ける
    await new Library(viewer.browser, viewer.account).add();
  });

  it('確かめてから書くまでに下げられても、書かない', async () => {
    const { server, viewer, library, product } = await withViewer();
    await setRole(viewer, 'edit');
    beforeWrite({ server }, () => setRole(viewer, 'view'));
    const record = recordOf();
    await expectError(await library.put(product, 2, { record }), 403, 'view_only');
    expect(await count('products', `record = '${record}'`)).toBe(0);
  });

  it('下げられる前に書けていた送信は、送り直すと、書けたと返る', async () => {
    const { viewer, library } = await withViewer();
    await setRole(viewer, 'edit');
    const [id, writeId, record] = [crypto.randomUUID(), crypto.randomUUID(), recordOf()];
    expect((await library.put(id, 0, { writeId, record })).status).toBe(200);
    await setRole(viewer, 'view');
    const before = await dump();
    expect((await library.put(id, 0, { writeId, record })).status).toBe(200);
    expect(await dump()).toBe(before);
    await expectError(await library.put(id, 1), 403, 'view_only');
  });

  it('下げられる前に完全に消せていたものは、送り直すと、消せたと返る', async () => {
    const { viewer, library } = await withViewer();
    await setRole(viewer, 'edit');
    const deleted = await library.add();
    await library.write(deleted, 1, { deleted: true });
    expect((await library.purge(deleted, 2)).status).toBe(204);
    await setRole(viewer, 'view');
    const before = await dump();
    expect((await library.purge(deleted, 2)).status).toBe(204);
    expect(await dump()).toBe(before);
  });

  it('オーナーは、行の権限によらず書ける。オーナーでなくなると、行の権限に従う', async () => {
    const { owner, product } = await withViewer();
    await setRole(owner, 'view');
    const library = new Library(owner.browser, owner.vault);
    await library.write(product, 2);
    await run('UPDATE households SET manager_id = NULL');
    await expectError(await library.put(product, 3), 403, 'view_only');
  });

  it('前に「編集できる」だった人を「見るだけ」で招き直すと、見るだけになる', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    await admit(owner, guest, 'edit');
    await end(guest);
    await run("DELETE FROM vault_key_wraps WHERE holder_kind = 'member'");
    await admit(owner, guest, 'view');
    expect(await roleOf(guest)).toBe('view');
    expect((await guest.list()).ended).toEqual([]);
    const library = new Library(guest.browser, owner.vault);
    await expectError(await library.put(crypto.randomUUID(), 0), 403, 'view_only');
  });
});

describe('上限', () => {
  it('オーナーになれるのは 10 個まで。同時に作っても超えない', async () => {
    const { owner } = await setUp();
    await owner.create();
    await joinMany(owner, 8, owner.id);
    const first = await owner.newHousehold();
    const bodies = [first, await owner.newHousehold()];
    const responses = await Promise.all(bodies.map((body) => owner.browser.post(SHARED, body)));
    expect(statuses(responses)).toEqual([204, 409]);
    const refused = responses.find(({ status }) => status === 409);
    expect(refused && (await answer(refused))).toEqual([
      409,
      { error: 'owned_household_limit_reached' },
    ]);
    expect(await count('households')).toBe(10);
  });

  it('入れるのは 20 個まで。作る・申し込む・認めるのどれでも超えない', async () => {
    const { owner, guest, others } = await setUp(3);
    const [other] = others;
    if (!other) throw new Error('unexpected');
    await owner.create();
    await other.create();
    await joinMany(guest, 19);
    const invites = [await owner.invite(), await other.invite()] as const;
    for (const invite of invites) await guest.join(invite);
    const approvals = [
      await owner.newApproval(invites[0].id),
      await other.newApproval(invites[1].id),
    ] as const;
    // 断った理由は、オーナーに伝えない
    const responses = await Promise.all([
      owner.sendApproval(invites[0].id, approvals[0]),
      other.sendApproval(invites[1].id, approvals[1]),
    ]);
    expect(statuses(responses)).toEqual([204, 404]);
    const refused = responses.find(({ status }) => status === 404);
    expect(refused && (await answer(refused))).toEqual(NOT_FOUND);
    expect(await count('household_members', `account_id = '${guest.id}'`)).toBe(20);

    const created = await guest.browser.post(SHARED, await guest.newHousehold());
    await expectError(created, 409, 'household_limit_reached');
    const spare = await owner.invite();
    const { body } = await guest.newRequest(spare);
    await expectError(await guest.request(spare, body), 409, 'household_limit_reached');
  });

  it('もう入っている保管庫には申し込めず、2 つの招待で申し込んでも入るのは 1 回', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    const invites = [await owner.invite('view'), await owner.invite('edit')] as const;
    for (const invite of invites) await guest.join(invite);
    await owner.approve(invites[0].id);
    guest.vault = owner.vault;
    const approval = await owner.newApproval(invites[1].id);
    expect(await answer(await owner.sendApproval(invites[1].id, approval))).toEqual(NOT_FOUND);
    expect(await roleOf(guest)).toBe('view');
    const own = await owner.invite();
    for (const person of [owner, guest]) {
      const { body } = await person.newRequest(own);
      await expectError(await person.request(own, body), 409, 'already_in_household');
    }
  });
});

describe('スイッチと回数', () => {
  it('切では、作る・招く・開く・申し込む・認めるを断る。見る・取り消す・包み直すはできる', async () => {
    const { server, owner, guest, others } = await setUp(3);
    const [applicant] = others;
    if (!applicant) throw new Error('unexpected');
    await owner.create();
    await admit(owner, guest);
    const [invite, open] = [await owner.invite(), await owner.invite()];
    const { body: request } = await applicant.newRequest(open);
    await applicant.join(invite);
    const approval = await owner.newApproval(invite.id);
    const next = await owner.newInvite();
    const created = await applicant.newHousehold();
    server.env.HOUSEHOLD_ENABLED = 'false';
    for (const response of [
      await applicant.browser.post(SHARED, created),
      await owner.sendInvite(next),
      await applicant.openInvite(open.lookup),
      await applicant.request(open, request),
      await owner.sendApproval(invite.id, approval),
    ]) {
      expect(await answer(response)).toEqual(NOT_FOUND);
    }
    expect(await owner.list()).toMatchObject({ enabled: false, households: [{}] });
    expect(await guest.events()).toHaveLength(1);
    expect((await guest.rewrap(await guest.newRewrap())).status).toBe(204);
    expect((await owner.cancel(invite)).status).toBe(204);
  });

  it('申し込みにだけ、接続元ごとの少ない上限を置く', async () => {
    const { server, owner, guest } = await setUp();
    await owner.create();
    const invite = await owner.invite();
    const { body } = await guest.newRequest(invite);
    server.env.ANONYMOUS_WRITE_LIMITER = { limit: () => Promise.resolve({ success: false }) };
    await expectError(await guest.request(invite, body), 429, 'too_many_requests');
    expect((await guest.browser.get(SHARED)).status).toBe(200);
  });
});

describe('1 つ前の画面とコード', () => {
  it('前の画面には、入っていないのと同じ形を返す。書く API は、もうない', async () => {
    const { sent, server, owner } = await setUp();
    await owner.create();
    const old = '/api/household';
    const response = await owner.browser.get(`${old}?since=0`);
    // 前の画面は、項目が 1 つでも違うと断る
    expect(await answer(response)).toEqual([200, { enabled: false, household: null }]);
    expect((await new Browser(server).get(old)).status).toBe(401);
    const pending = new Browser(server);
    await pending.signIn(sent, emailOf(0));
    expect((await pending.get(old)).status).toBe(403);
    const before = await dump();
    for (const [method, path] of [
      ['POST', old],
      ['POST', `${old}/invites`],
      ['POST', `${old}/invites/open`],
      ['PUT', `${old}/wrap`],
    ] as const) {
      const body = await owner.newHousehold();
      const sending = method === 'POST' ? owner.browser.post(path, body) : owner.put(path, body);
      expect((await sending).status).toBe(404);
    }
    expect(await dump()).toBe(before);
  });

  it('前のコードが置いた行は「編集できる」になり、使っている招待の値は台帳に入る', async () => {
    await reset();
    const before = env.MIGRATIONS.filter(({ name }) => name < '0011');
    expect(before).toHaveLength(10);
    await applyD1Migrations(env.DB, before);
    const member = (vault: string) =>
      run(
        `INSERT INTO household_members (vault_id, account_id, name, name_key_version, name_version, notes, notes_version, notes_term, joined_at, ended_at) VALUES (?, 'a', 'n', 1, 1, 'c', 1, 1, 0, NULL)`,
        vault,
      );
    const invite = (id: string) =>
      run(
        `INSERT INTO household_invites (vault_id, id, key_version, lookup, content, secret, expires_at) VALUES ('v', ?, 1, ?, 'c', 's', 1)`,
        id,
        `lookup-${id}`,
      );
    await run("INSERT INTO vaults VALUES ('v', 'household', 1, 0)");
    await member('v');
    await invite('i');
    await applyD1Migrations(env.DB, env.MIGRATIONS);
    // 新しい表のまま、前のコードの文も動く
    await member('w');
    await invite('j');
    expect(await count('household_members', "role = 'edit'")).toBe(2);
    expect(await count('household_invites', "role = 'edit'")).toBe(2);
    expect(await count('household_invite_lookups', "lookup = 'lookup-i'")).toBe(1);
  });
});
