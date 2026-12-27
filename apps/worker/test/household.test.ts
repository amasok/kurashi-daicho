// 共有の保管庫を作る・招く・参加する (docs/stage-5.md の「招待から参加まで」)
import { vaultKeyWrapsResponseSchema } from '@torisetsu/contract/vault';
import { decryptRecord, importVaultKey, recordKeyFromVaultKey } from '@torisetsu/crypto';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { base64Url, Browser, bytesOf, count, dump, expectError } from './support/client.ts';
import { admit, emailOf, HOME, invitesOf, OPEN, setUp, SHARED } from './support/household.ts';
import { Library } from './support/library.ts';
import { DAY, runDaily } from './support/reset.ts';

const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();
const NOT_FOUND = [404, { error: 'not_found' }];
const answer = async (response: Response) => [response.status, await response.json()];
const statuses = (responses: Response[]) => responses.map(({ status }) => status).sort();

describe('作る・招く・参加する', () => {
  it('はじめから終わりまで通り、参加した人が共有の保管庫の鍵を開いて、同じ名前を読める', async () => {
    const { sent, server, owner, guest } = await setUp();
    const mails = sent.length;
    expect(await owner.list()).toMatchObject({
      enabled: true,
      households: [],
      received: [],
      ended: [],
    });
    const made = await owner.create();
    const invite = await owner.invite();
    server.time += 1_000;
    const { invite: opened } = await guest.newRequest(invite);
    expect(opened).toMatchObject({
      householdId: made.id,
      members: 1,
      requested: false,
      notesVersion: 0,
      expiresAt: server.time - 1_000 + 7 * DAY,
    });
    await guest.join(invite);
    expect((await guest.list()).households).toEqual([]);
    server.time += 1_000;
    await owner.approve(invite.id);
    guest.vault = made.id;

    const [mine, theirs] = [await owner.shared(), await guest.shared()];
    expect(theirs).toMatchObject({
      id: made.id,
      managerId: owner.id,
      term: 1,
      keyWrap: { kind: 'member' },
      notes: { version: 1, term: 1 },
      invites: [],
    });
    expect(mine).toMatchObject({
      keyWrap: { kind: 'shared' },
      notes: { version: 2 },
      invites: [],
    });
    expect(theirs.members.map(({ accountId }) => accountId)).toEqual([owner.id, guest.id]);
    const events = await guest.events();
    expect(events).toEqual(await owner.events());

    const vaultKey = await guest.vaultKey();
    expect(base64Url(vaultKey)).toBe(base64Url(await owner.vaultKey()));
    const key = await recordKeyFromVaultKey(await importVaultKey(vaultKey));
    const read = async (
      type: string,
      id: string,
      stored: { content: string; keyVersion: number; version?: number },
    ) => {
      const { content, keyVersion, version = 1 } = stored;
      const context = { vault: made.id, keyVersion, type, id, version };
      return new TextDecoder().decode(await decryptRecord(key, context, bytesOf(content)));
    };
    expect(await read('household', made.id, theirs.name)).toBe(HOME);
    const names = theirs.members.map(({ accountId, name }) =>
      read('household-member', accountId, name),
    );
    expect(await Promise.all(names)).toEqual([owner.name, guest.name]);
    const [event] = events;
    if (!event) throw new Error('no event');
    expect(event).toMatchObject({ kind: 'joined', accountId: guest.id, createdAt: server.time });
    expect(JSON.parse(await read('household-event', event.id, event))).toEqual({
      format: 1,
      name: guest.name,
    });
    // オーナーの控えには、確かめた公開鍵が入る
    expect((await owner.notes()).members?.map(({ account }) => account)).toEqual([guest.id]);
    // 知らせのメールは送らない
    expect(sent).toHaveLength(mails);
  });

  it('包み直すと、オーナーからの包みが自分の包みに替わる', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    await admit(owner, guest);
    const before = await guest.vaultKey();
    const body = await guest.newRewrap();
    const wrong = { ...body, authKey: owner.authKey };
    await expectError(await guest.rewrap(wrong), 403, 'proof_rejected');
    await expectError(await guest.rewrap({ ...body, keyVersion: 2 }), 409, 'vault_key_changed');
    expect((await guest.rewrap(body)).status).toBe(204);
    expect((await guest.shared()).keyWrap).toEqual({ kind: 'shared', wrap: body.keyWrap });
    expect(base64Url(await guest.vaultKey())).toBe(base64Url(before));
    expect(await count('vault_key_wraps', "holder_kind = 'member'")).toBe(0);

    // もう替わっていれば、何を送っても書かない
    const rows = await dump();
    expect((await guest.rewrap(await guest.newRewrap())).status).toBe(204);
    expect((await owner.rewrap(await owner.newRewrap())).status).toBe(204);
    expect(await dump()).toBe(rows);
  });

  it('鍵の組は 1 度だけ作り、違うものを送ると断る', async () => {
    const { owner, guest } = await setUp();
    const [first, second] = [await owner.newHousehold(), await owner.newHousehold()];
    expect(first.keyPair.publicKey).not.toBe(second.keyPair.publicKey);
    expect((await owner.browser.post(SHARED, first)).status).toBe(204);
    owner.vault = first.id;
    expect((await owner.keyPair()).body).toEqual(first.keyPair);

    // 申し込む前に、ほかの端末が作っていたとき
    const invite = await owner.invite();
    const { body } = await guest.newRequest(invite);
    const theirs = (await guest.newHousehold()).keyPair;
    await run(
      'INSERT INTO account_key_pairs VALUES (?, ?, ?, 0)',
      guest.id,
      theirs.publicKey,
      theirs.wrap,
    );
    await expectError(await guest.request(invite, body), 409, 'key_pair_changed');
    await guest.join(invite);
    expect((await guest.keyPair()).body).toEqual(theirs);
  });

  it('共有の保管庫の製品を、メンバーは読み書きでき、ほかの人はできない', async () => {
    const { owner, guest, others } = await setUp(3);
    const { id } = await owner.create();
    const product = await new Library(owner.browser, id).add();
    const [stranger] = others;
    if (!stranger) throw new Error('unexpected');
    const invite = await owner.invite();
    await guest.join(invite);
    // 申し込んだだけでは、何も見えない
    for (const someone of [guest, stranger]) {
      const library = new Library(someone.browser, id);
      expect((await library.put(crypto.randomUUID(), 0)).status).toBe(404);
      expect((await someone.browser.get(`/api/library/vaults/${id}/products`)).status).toBe(404);
    }
    await owner.approve(invite.id);
    guest.vault = id;
    const shared = new Library(guest.browser, id);
    expect((await shared.find(product))?.version).toBe(1);
    await shared.write(product, 1);
    await shared.add();
    // 終わったメンバーは、包みが残っていても開けない
    await guest.rewrap(await guest.newRewrap());
    await run('UPDATE household_members SET ended_at = 1 WHERE account_id = ?', guest.id);
    expect((await shared.put(product, 2)).status).toBe(404);
    expect((await guest.list()).households).toEqual([]);
    // 自分用は続けて使える
    await new Library(guest.browser, guest.account).add();
  });

  it('自分用の鍵の一覧には、共有の保管庫のものを混ぜない', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    await admit(owner, guest);
    await guest.rewrap(await guest.newRewrap());
    for (const { browser, account } of [owner, guest]) {
      const response = await browser.get('/api/vault/key-wraps');
      const { vaults } = vaultKeyWrapsResponseSchema.parse(await response.json());
      expect(vaults.map(({ id }) => id)).toEqual([account.request.vault.id]);
    }
  });

  it('前にいた人が戻ると、控えと名札の版は続きから数える', async () => {
    const { server, owner, guest } = await setUp();
    await owner.create();
    await admit(owner, guest);
    server.time += DAY;
    await run('UPDATE household_members SET ended_at = 1 WHERE account_id = ?', guest.id);
    await run("DELETE FROM vault_key_wraps WHERE holder_kind = 'member'");
    const invite = await owner.invite();
    const { invite: opened, body } = await guest.newRequest(invite);
    expect(opened.notesVersion).toBe(1);
    const restarted = { ...body, notes: { ...body.notes, version: 1 } };
    await expectError(await guest.request(invite, restarted), 409, 'household_changed');
    expect((await guest.request(invite, body)).status).toBe(204);
    const approval = await owner.newApproval(invite.id);
    expect(approval.memberName.version).toBe(2);
    const older = { ...approval, memberName: { ...approval.memberName, version: 1 } };
    await expectError(await owner.sendApproval(invite.id, older), 409, 'household_changed');
    expect((await owner.sendApproval(invite.id, approval)).status).toBe(204);
    const household = await guest.shared();
    expect(household.notes.version).toBe(2);
    // 参加する前の知らせは返さない
    expect((await guest.events()).map(({ createdAt }) => createdAt)).toEqual([server.time]);
    expect(await owner.events()).toHaveLength(2);
    expect(await count('household_members')).toBe(2);
  });
});

describe('知らせ', () => {
  it('渡した日時か、それより後のものだけを、新しい順に返す', async () => {
    const { server, owner, guest, others } = await setUp(3);
    const [other] = others;
    if (!other) throw new Error('unexpected');
    await owner.create();
    const first = server.time;
    await admit(owner, guest);
    server.time += 1_000;
    await admit(owner, other);
    const people = async (since?: number) =>
      (await owner.events(since)).map(({ accountId }) => accountId);
    expect(await people()).toEqual([other.id, guest.id]);
    expect(await people(first)).toEqual([other.id, guest.id]);
    expect(await people(first + 1)).toEqual([other.id]);
    expect(await people(server.time + 1)).toEqual([]);
    // 後から入った人には、前の人の参加を返さない
    expect(await other.events()).toHaveLength(1);
  });
});

describe('送り直し', () => {
  it('どの操作も、同じ内容の送り直しは成功にし、2 度は書かない', async () => {
    const { owner, guest } = await setUp();
    const again = async (send: () => Promise<Response>) => {
      expect((await send()).status).toBe(204);
      const before = await dump();
      expect((await send()).status).toBe(204);
      expect(await dump()).toBe(before);
    };
    const household = await owner.newHousehold();
    await again(() => owner.browser.post(SHARED, household));
    owner.vault = household.id;
    const invite = await owner.newInvite();
    await again(() => owner.sendInvite(invite));
    const { body: request } = await guest.newRequest(invite);
    await again(() => guest.request(invite, request));
    expect(await (await guest.openInvite(invite.lookup)).json()).toMatchObject({ requested: true });
    const approval = await owner.newApproval(invite.id);
    await again(() => owner.sendApproval(invite.id, approval));
    guest.vault = household.id;
    const rewrap = await guest.newRewrap();
    await again(() => guest.rewrap(rewrap));
    // 相手が包み直した後に届いた送り直しも同じ
    expect((await owner.sendApproval(invite.id, approval)).status).toBe(204);
    expect(await count('household_members')).toBe(2);
    expect(await count('household_events')).toBe(1);
  });

  it('上限に達した後でも、もう書けていたものの送り直しは成功にする', async () => {
    const { owner } = await setUp(2, { HOUSEHOLD_DAILY_LIMIT: '2' });
    const body = await owner.create();
    expect((await owner.browser.post(SHARED, body)).status).toBe(204);
  });
});

describe('同時の操作', () => {
  it('2 人が同時に申し込んでも、1 人だけ。もう 1 人には、使われていると返す', async () => {
    const { owner, guest, others } = await setUp(3);
    const [rival] = others;
    if (!rival) throw new Error('unexpected');
    await owner.create();
    const invite = await owner.invite();
    const [a, b] = [await guest.newRequest(invite), await rival.newRequest(invite)];
    const responses = await Promise.all([
      guest.request(invite, a.body),
      rival.request(invite, b.body),
    ]);
    expect(statuses(responses)).toEqual([204, 409]);
    const loser = responses[0].status === 409 ? guest : rival;
    await expectError(await loser.openInvite(invite.lookup), 409, 'invite_taken');
    // 断られたほうの鍵の組は、置かない
    expect(await count('account_key_pairs')).toBe(2);
  });

  it('2 台で同時に認めても、メンバーと知らせは 1 つ。別の人を認めた後は、読み直すまで断る', async () => {
    const { owner, guest, others } = await setUp(3);
    const [next] = others;
    if (!next) throw new Error('unexpected');
    await owner.create();
    const [first, second] = [await owner.invite(), await owner.invite()];
    await guest.join(first);
    await next.join(second);
    const approvals = [await owner.newApproval(first.id), await owner.newApproval(first.id)];
    const later = await owner.newApproval(second.id);
    const responses = await Promise.all(
      approvals.map((body) => owner.sendApproval(first.id, body)),
    );
    expect(statuses(responses)).toEqual([204, 404]);
    expect([await count('household_members'), await count('household_events')]).toEqual([2, 1]);
    // 前に読んだ控えで上書きして、確かめた公開鍵をなくさない
    await expectError(await owner.sendApproval(second.id, later), 409, 'household_changed');
    await owner.approve(second.id);
    expect((await owner.notes()).members).toHaveLength(2);
  });

  it('取り消しと申し込み、取り消しと承認が重なっても、消した招待では参加できない', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    const first = await owner.invite();
    const { body } = await guest.newRequest(first);
    const [cancelled, requested] = await Promise.all([
      owner.cancel(first),
      guest.request(first, body),
    ]);
    expect(cancelled.status).toBe(204);
    expect([204, 404]).toContain(requested.status);
    expect(await count('household_invites')).toBe(0);

    const second = await owner.invite();
    await guest.join(second);
    const approval = await owner.newApproval(second.id);
    const responses = await Promise.all([
      owner.browser.copy().send(`${invitesOf(owner.vault)}/${second.id}`, {
        method: 'DELETE',
        headers: { Origin: 'https://torisetsu.example', 'Content-Type': 'application/json' },
        body: '{}',
      }),
      owner.sendApproval(second.id, approval),
    ]);
    expect(statuses(responses)).toEqual([204, 404]);
    const approved = responses[1].status === 204;
    expect(await count('household_members')).toBe(approved ? 2 : 1);
    expect(await count('vault_key_wraps', "holder_kind = 'member'")).toBe(approved ? 1 : 0);
  });

  it('同時に招いても、使えるものは 3 つまで。取り消すか切れると、また招ける', async () => {
    const { server, owner } = await setUp();
    await owner.create();
    const made = await Promise.all(Array.from({ length: 5 }, () => owner.newInvite()));
    const responses = await Promise.all(
      made.map(({ body }) => owner.browser.copy().post(invitesOf(owner.vault), body)),
    );
    expect(statuses(responses)).toEqual([204, 204, 204, 409, 409]);
    const refused = responses.find(({ status }) => status === 409);
    expect(refused && (await answer(refused))).toEqual([409, { error: 'invite_limit_reached' }]);
    const [live] = (await owner.shared()).invites;
    expect((await owner.delete(`${invitesOf(owner.vault)}/${live?.id ?? ''}`)).status).toBe(204);
    await owner.invite();
    server.time += 7 * DAY;
    await owner.invite();
    expect((await owner.shared()).invites).toHaveLength(1);
  });

  it('同時に送っても、1 日の重さの上限を超えない。次の日 (UTC) には、また使える', async () => {
    const { server, owner, guest } = await setUp(2, { HOUSEHOLD_DAILY_LIMIT: '11' });
    await owner.create();
    const invites = await Promise.all([owner.newInvite(), owner.newInvite()]);
    await run('UPDATE household_counts SET weight = 10');
    const responses = await Promise.all(
      invites.map(({ body }) => owner.browser.copy().post(invitesOf(owner.vault), body)),
    );
    expect(statuses(responses)).toEqual([204, 429]);
    const [invite] = invites.filter((_, index) => responses[index]?.status === 204);
    if (!invite) throw new Error('unexpected');

    const { body } = await guest.newRequest(invite);
    const before = await dump();
    await expectError(await guest.request(invite, body), 429, 'daily_limit_reached');
    expect(await dump()).toBe(before);
    server.time += DAY;
    await guest.join(invite);
    await owner.approve(invite.id);
    expect(await count('household_counts', 'weight = 7')).toBe(1);
  });
});

describe('断る', () => {
  it('使えない招待は、どの理由でも同じ応答にする', async () => {
    const { server, owner, guest, others } = await setUp(4);
    const [other, late] = others;
    if (!other || !late) throw new Error('unexpected');
    await owner.create();
    await other.create();
    const [used, cancelled, expired] = [
      await owner.invite(),
      await owner.invite(),
      await other.invite(),
    ];
    const bodies = [
      (await late.newRequest(used)).body,
      (await late.newRequest(cancelled)).body,
      (await late.newRequest(expired)).body,
    ];
    await guest.join(used);
    await owner.approve(used.id);
    await owner.cancel(cancelled);
    server.time += 7 * DAY;
    const unknown = { ...used, id: crypto.randomUUID(), lookup: base64Url(new Uint8Array(32)) };
    for (const [index, invite] of [used, cancelled, expired, unknown].entries()) {
      const body = { ...(bodies[index] ?? bodies[0]), lookup: invite.lookup };
      expect(await answer(await late.openInvite(invite.lookup))).toEqual(NOT_FOUND);
      expect(
        await answer(await late.browser.post(`${SHARED}/invites/${invite.id}/request`, body)),
      ).toEqual(NOT_FOUND);
    }
  });

  it('招待の ID だけを知っていて、秘密を知らなければ、使われているかも分からない', async () => {
    const { owner, guest, others } = await setUp(3);
    const [stranger] = others;
    if (!stranger) throw new Error('unexpected');
    await owner.create();
    const invite = await owner.invite();
    const { body } = await stranger.newRequest(invite);
    const guessed = { ...body, lookup: base64Url(new Uint8Array(32)) };
    expect(await answer(await stranger.request(invite, guessed))).toEqual(NOT_FOUND);
    await guest.join(invite);
    expect(await answer(await stranger.request(invite, guessed))).toEqual(NOT_FOUND);
    await expectError(await stranger.request(invite, body), 409, 'invite_taken');
  });

  it('オーナーのほかは、招く・取り消す・認めるのどれもできず、申し込みも見えない', async () => {
    const { owner, guest, others } = await setUp(4);
    const [outsider, applicant] = others;
    if (!outsider || !applicant) throw new Error('unexpected');
    await owner.create();
    await admit(owner, guest);
    const invite = await owner.invite();
    await applicant.join(invite);
    const approval = await owner.newApproval(invite.id);
    const { body } = await owner.newInvite();
    // 保管庫の ID を知っていても、メンバーでなければ、ないものと同じ
    outsider.vault = applicant.vault = owner.vault;
    const before = await dump();
    for (const [someone, expected] of [
      [guest, [403, { error: 'forbidden' }]],
      [outsider, NOT_FOUND],
      [applicant, NOT_FOUND],
    ] as const) {
      const { authKey, browser } = someone;
      expect(
        await answer(await browser.post(invitesOf(owner.vault), { ...body, authKey })),
      ).toEqual(expected);
      expect(await answer(await someone.cancel(invite))).toEqual(expected);
      expect(await answer(await someone.sendApproval(invite.id, { ...approval, authKey }))).toEqual(
        expected,
      );
    }
    expect(await dump()).toBe(before);
    expect((await guest.shared()).invites).toEqual([]);

    // ほかの共有の保管庫のオーナーにも、招待があるかどうかは分からない
    await outsider.create();
    expect(await answer(await outsider.cancel(invite))).toEqual(NOT_FOUND);
    const theirs = { ...approval, authKey: outsider.authKey };
    expect(await answer(await outsider.sendApproval(invite.id, theirs))).toEqual(NOT_FOUND);
    expect(await count('household_invites')).toBe(1);
    expect(
      await count('household_members', "ended_at IS NULL AND account_id <> '" + outsider.id + "'"),
    ).toBe(2);
  });

  it('authKey が違うと、証しの要る操作はどれも書かない', async () => {
    const { owner, guest } = await setUp();
    const household = await owner.newHousehold();
    const authKey = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const refusedBy = async (send: Promise<Response>) => {
      await expectError(await send, 403, 'proof_rejected');
    };
    await refusedBy(owner.browser.post(SHARED, { ...household, authKey }));
    await owner.browser.post(SHARED, household);
    owner.vault = household.id;
    const invite = await owner.newInvite();
    await refusedBy(owner.browser.post(invitesOf(owner.vault), { ...invite.body, authKey }));
    await owner.sendInvite(invite);
    const { body } = await guest.newRequest(invite);
    await refusedBy(guest.request(invite, { ...body, authKey }));
    await guest.request(invite, body);
    const approval = await owner.newApproval(invite.id);
    await refusedBy(owner.sendApproval(invite.id, { ...approval, authKey }));
    expect(await count('household_members')).toBe(1);
    // 証しがない要求は、形が違うものとして断る
    for (const [path, whole] of [
      [SHARED, household],
      [invitesOf(owner.vault), invite.body],
      [`${SHARED}/invites/${invite.id}/request`, body],
      [`${invitesOf(owner.vault)}/${invite.id}/approve`, approval],
    ] as const) {
      const without = { ...whole, authKey: undefined };
      await expectError(await owner.browser.post(path, without), 400, 'invalid_request');
    }
  });

  it('画面で見たものと違う申し込みと、いまと違う鍵の版では認めない', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    const invite = await owner.invite();
    const seen = (await guest.newRequest(invite)).body.content;
    await guest.join(invite);
    const approval = await owner.newApproval(invite.id);
    await expectError(
      await owner.sendApproval(invite.id, { ...approval, request: seen }),
      404,
      'not_found',
    );
    await expectError(
      await owner.sendApproval(invite.id, { ...approval, keyVersion: 2 }),
      409,
      'vault_key_changed',
    );
    await expectError(
      await owner.browser.post(invitesOf(owner.vault), {
        ...(await owner.newInvite()).body,
        keyVersion: 2,
      }),
      409,
      'vault_key_changed',
    );
    expect(await count('household_members')).toBe(1);
  });

  it('招いた後に鍵の版が進んでいたら、前の版の招待では認めない', async () => {
    const { owner, guest } = await setUp();
    const { id } = await owner.create();
    const invite = await owner.invite();
    await guest.join(invite);
    const approval = await owner.newApproval(invite.id);
    await run('UPDATE vaults SET key_version = 2 WHERE id = ?', id);
    await run('UPDATE vault_key_wraps SET key_version = 2 WHERE vault_id = ?', id);
    const response = await owner.sendApproval(invite.id, { ...approval, keyVersion: 2 });
    await expectError(response, 404, 'not_found');
    expect(await count('household_members')).toBe(1);
  });

  it('8 人までで、9 人目は認めない。いちばん長い名前でも、要求は大きさの上限に収まる', async () => {
    const { owner, guest, others } = await setUp(9);
    // 暗号化した後にいちばん長くなるもの (UTF-8 で 3 バイト、JSON で 2 文字)
    for (const [index, person] of [owner, guest, ...others].entries()) {
      person.name = (index % 2 === 0 ? '架' : '"').repeat(40);
    }
    await owner.create();
    await admit(owner, guest);
    const last = others.at(-1);
    if (!last) throw new Error('unexpected');
    for (const other of others.slice(0, -2)) await admit(owner, other);
    const waiting = [await owner.invite(), await owner.invite()] as const;
    const eighth = others.at(-2);
    await eighth?.join(waiting[0]);
    await last.join(waiting[1]);
    await owner.approve(waiting[0].id);
    const approval = await owner.newApproval(waiting[1].id);
    await expectError(await owner.sendApproval(waiting[1].id, approval), 409, 'household_full');
    const next = (await owner.newInvite()).body;
    await expectError(
      await owner.browser.post(invitesOf(owner.vault), next),
      409,
      'household_full',
    );
    expect((await owner.shared()).members).toHaveLength(8);
  }, 30_000);

  it('ほかの保管庫の ID では作れない', async () => {
    const { owner, guest } = await setUp();
    const theirs = await guest.create();
    for (const id of [theirs.id, guest.account.request.vault.id]) {
      const body = { ...(await owner.newHousehold()), id };
      await expectError(await owner.browser.post(SHARED, body), 400, 'invalid_request');
    }
    expect(await count('account_key_pairs')).toBe(1);
  });

  it('形の違う要求を断る', async () => {
    const { owner } = await setUp();
    const body = await owner.newHousehold();
    const long = base64Url(new Uint8Array(150).fill(1, 0, 1));
    for (const changed of [
      { ...body, name: long },
      { ...body, keyPair: { ...body.keyPair, publicKey: base64Url(new Uint8Array(65)) } },
      { ...body, keyPair: { ...body.keyPair, publicKey: base64Url(new Uint8Array(33).fill(4)) } },
      { ...body, extra: 1 },
      { ...body, id: 'x' },
    ]) {
      await expectError(await owner.browser.post(SHARED, changed), 400, 'invalid_request');
    }
    for (const since of ['-1', 'x', '1.5', '01']) {
      const path = `${SHARED}/${crypto.randomUUID()}/events?since=${since}`;
      expect((await owner.browser.get(path)).status).toBe(400);
    }
    await expectError(await owner.delete(`${invitesOf(owner.vault)}/x`), 404, 'not_found');
  });

  it.each([
    ['無効にした', 'UPDATE accounts SET disabled_at = 1 WHERE id = ?', 401],
    [
      '退会した',
      "UPDATE accounts SET detached_at = 1798000000000, detached_by = 'withdrawal' WHERE id = ?",
      401,
    ],
    [
      '作り直した',
      "UPDATE accounts SET detached_at = 1798000000000, detached_by = 'reset' WHERE id = ?",
      403,
    ],
    [
      '付け戻しで切り離した',
      "UPDATE accounts SET detached_at = 1798000000000, detached_by = 'restore' WHERE id = ?",
      403,
    ],
  ])(
    '%sアカウントは、共有の保管庫の API を使えず、認められもせず、招待も使えなくなる',
    async (_, change, status) => {
      const { owner, guest, others } = await setUp(3);
      const [reader] = others;
      if (!reader) throw new Error('unexpected');
      await owner.create();
      const [invite, spare] = [await owner.invite(), await owner.invite()];
      await guest.join(invite);
      const approval = await owner.newApproval(invite.id);
      const rewrap = await owner.newRewrap();
      const household = await guest.newHousehold();
      const next = (await owner.newInvite()).body;

      await run(change, guest.id);
      expect((await guest.browser.get(SHARED)).status).toBe(status);
      expect((await guest.browser.post(SHARED, household)).status).toBe(status);
      expect((await guest.openInvite(spare.lookup)).status).toBe(status);
      expect(await answer(await owner.sendApproval(invite.id, approval))).toEqual(NOT_FOUND);

      await run(change, owner.id);
      expect((await owner.browser.get(SHARED)).status).toBe(status);
      for (const response of [
        await owner.browser.post(invitesOf(owner.vault), next),
        await owner.sendApproval(invite.id, approval),
        await owner.cancel(invite),
        await owner.rewrap(rewrap),
      ]) {
        expect(response.status).toBe(status);
      }
      expect(await answer(await reader.openInvite(spare.lookup))).toEqual(NOT_FOUND);
      expect(await count('household_members')).toBe(1);
    },
  );

  it('開いていないセッションでは、何もできない', async () => {
    const { sent, server, owner } = await setUp();
    await owner.create();
    const invite = await owner.invite();
    const pending = new Browser(server);
    await pending.signIn(sent, emailOf(0));
    for (const [browser, status] of [
      [new Browser(server), 401],
      [pending, 403],
    ] as const) {
      expect((await browser.get(SHARED)).status).toBe(status);
      expect((await browser.get('/api/identity/key-pair')).status).toBe(status);
      expect((await browser.post(invitesOf(owner.vault), invite.body)).status).toBe(status);
      expect((await browser.post(OPEN, { lookup: invite.lookup })).status).toBe(status);
    }
  });
});

describe('漏らさない', () => {
  it('招待の秘密・鍵・名前の平文が、DB・メール・ログ・応答に出ない', async () => {
    const logs = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const { sent, owner, guest } = await setUp();
    await owner.create();
    const { invite, request, approval } = await admit(owner, guest);
    const responses = [
      await owner.browser.get(SHARED),
      await guest.browser.get(SHARED),
      await guest.browser.get('/api/identity/key-pair'),
      await guest.request(invite, request),
      await owner.sendApproval(invite.id, { ...approval, request: base64Url(invite.secret) }),
    ];
    const everything = [
      await dump(),
      JSON.stringify(sent),
      JSON.stringify(logs.map(({ mock }) => mock.calls)),
      ...(await Promise.all(responses.map((response) => response.text()))),
    ].join('\n');
    const text = (value: string) => [value, base64Url(new TextEncoder().encode(value))];
    for (const secret of [
      base64Url(invite.secret),
      base64Url(await owner.vaultKey()),
      base64Url(guest.account.accountKey),
      owner.authKey,
      guest.authKey,
      ...text(HOME),
      ...text(owner.name),
      ...text(guest.name),
    ]) {
      expect(everything).not.toContain(secret);
    }
  });
});

describe('申し込みの回数', () => {
  it('接続元ごとの上限は、だれでも書ける API と同じものを使う', async () => {
    const keys: string[] = [];
    const limiter = {
      limit: ({ key }: { key: string }) => {
        keys.push(key);
        return Promise.resolve({ success: false });
      },
    };
    const { server, owner, guest } = await setUp();
    await owner.create();
    const invite = await owner.invite();
    const { body } = await guest.newRequest(invite);
    server.env.ANONYMOUS_WRITE_LIMITER = limiter;
    await expectError(await guest.request(invite, body), 429, 'too_many_requests');
    expect(keys).toHaveLength(1);
    // ほかの道は、この上限を使わない
    expect((await guest.browser.get(SHARED)).status).toBe(200);
    expect(keys).toHaveLength(1);
  });
});

describe('片付け', () => {
  it('切れた招待と、30 日たった知らせと、前の日の重さを消す', async () => {
    const { server, owner, guest } = await setUp();
    await owner.create();
    await admit(owner, guest);
    await owner.invite();
    await runDaily(server);
    expect([
      await count('household_invites'),
      await count('household_events'),
      await count('household_counts'),
    ]).toEqual([1, 1, 1]);
    server.time += 7 * DAY;
    await runDaily(server);
    expect([
      await count('household_invites'),
      await count('household_events'),
      await count('household_counts'),
    ]).toEqual([0, 1, 0]);
    server.time += 23 * DAY;
    await runDaily(server);
    expect(await count('household_events')).toBe(0);
    expect([await count('households'), await count('household_members')]).toEqual([1, 2]);
  });
});
