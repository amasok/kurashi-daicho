// `/api/shared` を壊しにいく側のテスト: 同時に送る、確かめてから書くまでの割り込み、取り違え、混ぜて使う
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { count, dump, expectError, type Server } from './support/client.ts';
import { Files } from './support/files.ts';
import { HOUSEHOLD, INVITES } from './support/household.ts';
import { Library } from './support/library.ts';
import { DAY } from './support/reset.ts';
import {
  admit,
  invitesOf,
  setUpShared,
  SHARED,
  type SharedInvite,
  type SharedPerson,
} from './support/shared.ts';

const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();
const statuses = (responses: Response[]) => responses.map(({ status }) => status).sort();
const errorsOf = async (responses: Response[]) =>
  (
    await Promise.all(
      responses
        .filter(({ status }) => status !== 204)
        .map(async (response) => (await response.json<{ error: string }>()).error),
    )
  ).sort();

/** `matching` の文を含む、次の batch の直前に 1 度だけ割り込む。返る関数は、割り込んだ直後の DB の中身 */
function beforeBatch(server: Server, matching: RegExp, action: () => Promise<unknown>) {
  const { DB } = server.env;
  const marked = new WeakSet<object>();
  let after: string | undefined;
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
      if (after === undefined && statements.some((statement) => marked.has(statement))) {
        await action();
        after = await dump();
      }
      return DB.batch(statements);
    },
  } as unknown as D1Database;
  return () => {
    server.env.DB = DB;
    if (after === undefined) throw new Error('not interrupted');
    return after;
  };
}

const setRole = (person: SharedPerson, role: 'view' | 'edit') =>
  run('UPDATE household_members SET role = ? WHERE account_id = ?', role, person.id);
const end = (person: SharedPerson, vault: string) =>
  run(
    'UPDATE household_members SET ended_at = 7 WHERE vault_id = ? AND account_id = ?',
    vault,
    person.id,
  );

/** 行だけのメンバーを足して、人数を増やす */
async function fill(vault: string, people: number) {
  await env.DB.batch(
    Array.from({ length: people }, () =>
      env.DB.prepare(
        "INSERT INTO household_members VALUES (?1, ?2, ?3, 1, 1, ?3, 1, 1, 0, NULL, 'edit')",
      ).bind(vault, crypto.randomUUID(), `AQ${'A'.repeat(40)}`),
    ),
  );
}

async function withApplicant() {
  const { server, owner, guest } = await setUpShared();
  await owner.create();
  const invite = await owner.inviteAs();
  const { body: request } = await guest.newRequest(invite);
  return { server, owner, guest, invite, request };
}

describe('同時に送る', () => {
  it('同じ内容の、作る・招く・申し込む・認める・包み直すは、どれも成功にし、1 回だけ書く', async () => {
    const { owner, guest } = await setUpShared();
    const household = await owner.newHousehold();
    const twice = (send: () => Promise<Response>) => Promise.all([send(), send()]);
    expect(statuses(await twice(() => owner.browser.post(SHARED, household)))).toEqual([204, 204]);
    owner.vault = household.id;
    const invite = await owner.newSharedInvite();
    expect(statuses(await twice(() => owner.sendInvite(invite)))).toEqual([204, 204]);
    const { body } = await guest.newRequest(invite);
    expect(statuses(await twice(() => guest.request(invite, body)))).toEqual([204, 204]);
    const approval = await owner.newApproval(invite.id);
    expect(statuses(await twice(() => owner.sendApproval(invite.id, approval)))).toEqual([
      204, 204,
    ]);
    guest.vault = owner.vault;
    const rewrap = await guest.newSharedRewrap();
    expect(statuses(await twice(() => guest.rewrap(rewrap)))).toEqual([204, 204]);
    expect(await count('households')).toBe(1);
    expect(await count('household_members')).toBe(2);
    expect(await count('household_events')).toBe(1);
    expect(await count('household_invite_lookups')).toBe(1);
    expect(await count('vault_key_wraps', "holder_kind = 'member'")).toBe(0);
    // 重さは、作る 2 + 招く 1 + 申し込む 1 + 認める 6
    expect(await count('household_counts', 'weight = 10')).toBe(1);
  });

  it('同じ招待に 2 人が同時に申し込んでも、受け付けるのは 1 人', async () => {
    const { owner, guest, others } = await setUpShared(3);
    const [other] = others;
    if (!other) throw new Error('unexpected');
    await owner.create();
    const invite = await owner.inviteAs();
    const [first, second] = [await guest.newRequest(invite), await other.newRequest(invite)];
    const responses = await Promise.all([
      guest.request(invite, first.body),
      other.request(invite, second.body),
    ]);
    expect(statuses(responses)).toEqual([204, 409]);
    expect(await errorsOf(responses)).toEqual(['invite_taken']);
  });

  it('生きている招待は、同時に招いても 3 つまで', async () => {
    const { owner } = await setUpShared();
    await owner.create();
    const invites: SharedInvite[] = [];
    for (let number = 0; number < 6; number += 1) invites.push(await owner.newSharedInvite());
    const responses = await Promise.all(invites.map((invite) => owner.sendInvite(invite)));
    expect(statuses(responses)).toEqual([204, 204, 204, 409, 409, 409]);
    expect(await count('household_invites')).toBe(3);
    expect(await count('household_invite_lookups')).toBe(3);
  });

  it('2 人が同じ探すための値で同時に招いても、招待は 1 つだけ', async () => {
    const { owner, guest } = await setUpShared();
    await owner.create();
    await guest.create();
    const mine = await owner.newSharedInvite();
    const theirs = await guest.newSharedInvite();
    const responses = await Promise.all([
      owner.sendInvite(mine),
      guest.sendInvite({ ...theirs, body: { ...theirs.body, lookup: mine.lookup } }),
    ]);
    expect(statuses(responses)).toEqual([204, 400]);
    expect(await count('household_invites')).toBe(1);
  });

  it('2 人が同じ ID の保管庫を同時に作っても、できるのは 1 つ', async () => {
    const { owner, guest } = await setUpShared();
    const mine = await owner.newHousehold();
    const theirs = { ...(await guest.newHousehold()), id: mine.id };
    const responses = await Promise.all([
      owner.browser.post(SHARED, mine),
      guest.browser.post(SHARED, theirs),
    ]);
    expect(statuses(responses)).toEqual([204, 400]);
    expect(await count('households')).toBe(1);
    expect(await count('household_members')).toBe(1);
    expect(await count('vault_key_wraps', `vault_id = '${mine.id}'`)).toBe(1);
  });

  it('鍵の組がまだない人が、違う鍵の組で 2 つ同時に作っても、置くのは 1 つ', async () => {
    const { owner } = await setUpShared();
    const bodies = [await owner.newHousehold(), await owner.newHousehold()];
    const responses = await Promise.all(bodies.map((body) => owner.browser.post(SHARED, body)));
    expect(statuses(responses)).toEqual([204, 409]);
    expect(await errorsOf(responses)).toEqual(['key_pair_changed']);
    expect(await count('households')).toBe(1);
    expect(await count('account_key_pairs')).toBe(1);
  });

  it('7 人の保管庫で 2 つの申し込みを同時に認めても、8 人を超えず、満員では招けない', async () => {
    const { owner, guest, others } = await setUpShared(3);
    const [other] = others;
    if (!other) throw new Error('unexpected');
    await owner.create();
    await fill(owner.vault, 6);
    const invites = [await owner.inviteAs(), await owner.inviteAs()] as const;
    await guest.join(invites[0]);
    await other.join(invites[1]);
    const approvals = [
      await owner.newApproval(invites[0].id),
      await owner.newApproval(invites[1].id),
    ] as const;
    const responses = await Promise.all([
      owner.sendApproval(invites[0].id, approvals[0]),
      owner.sendApproval(invites[1].id, approvals[1]),
    ]);
    expect(statuses(responses)).toEqual([204, 409]);
    expect(await errorsOf(responses)).toEqual(['household_full']);
    expect(await count('household_members', 'ended_at IS NULL')).toBe(8);
    const made = await owner.newSharedInvite();
    await expectError(await owner.sendInvite(made), 409, 'household_full');
  });

  it('1 日の重さの残りが 1 回分のとき、同時に招いても超えない', async () => {
    // 作るのが 2、招くのが 1
    const { owner } = await setUpShared(2, { HOUSEHOLD_DAILY_LIMIT: '3' });
    await owner.create();
    const invites = [await owner.newSharedInvite(), await owner.newSharedInvite()];
    const responses = await Promise.all(invites.map((invite) => owner.sendInvite(invite)));
    expect(statuses(responses)).toEqual([204, 429]);
    expect(await errorsOf(responses)).toEqual(['daily_limit_reached']);
    expect(await count('household_invites')).toBe(1);
    expect(await count('household_invite_lookups')).toBe(1);
  });
});

describe('確かめてから書くまでに変わる', () => {
  const loseOwnership = () => run('UPDATE households SET manager_id = NULL');

  it('オーナーでなくなった人は、招く・認める・取り消すのどれも書けない', async () => {
    const { server, owner, guest, invite, request } = await withApplicant();
    expect((await guest.request(invite, request)).status).toBe(204);
    const approval = await owner.newApproval(invite.id);
    const next = await owner.newSharedInvite();
    for (const [matching, send] of [
      [/household_counts/i, () => owner.sendInvite(next)],
      [/household_counts/i, () => owner.sendApproval(invite.id, approval)],
      [/delete from "household_invites"/i, () => owner.cancel(invite)],
    ] as const) {
      await run('UPDATE households SET manager_id = ?', owner.id);
      const interrupted = beforeBatch(server, matching, loseOwnership);
      const response = await send();
      const after = interrupted();
      await expectError(response, 403, 'forbidden');
      expect(await dump()).toBe(after);
    }
  });

  it('申し込みを送る間に取り消された招待には、何も書かない', async () => {
    const { server, guest, invite, request } = await withApplicant();
    const interrupted = beforeBatch(server, /household_counts/i, () =>
      run('DELETE FROM household_invites'),
    );
    const response = await guest.request(invite, request);
    const after = interrupted();
    await expectError(response, 404, 'not_found');
    expect(await dump()).toBe(after);
  });

  it('包み直す間に外された人は、何も書けない', async () => {
    const { server, owner, guest } = await setUpShared();
    await owner.create();
    await admit(owner, guest);
    const body = await guest.newSharedRewrap();
    const interrupted = beforeBatch(server, /into "vault_key_wraps"/i, () =>
      end(guest, owner.vault),
    );
    const response = await guest.rewrap(body);
    const after = interrupted();
    await expectError(response, 404, 'not_found');
    expect(await dump()).toBe(after);
  });

  it('ファイルの登録・断片・取りやめと、完全に消すのは、直前に下げられたら書かない', async () => {
    const { server, owner, guest } = await setUpShared();
    await owner.create();
    await admit(owner, guest);
    const library = new Library(guest.browser, owner.vault);
    const files = new Files(library);
    const waiting = crypto.randomUUID();
    expect((await files.register(waiting, 100)).status).toBe(204);
    const product = await library.add();
    await library.write(product, 1, { deleted: true });
    for (const [matching, send] of [
      [/insert into "files"/i, () => files.register(crypto.randomUUID(), 100)],
      [/insert into "file_chunks"/i, () => files.put(waiting, 0, new Uint8Array(100))],
      [/update "files"/i, () => files.remove(waiting)],
      [/delete|update "storage_usage"/i, () => library.purge(product, 2)],
    ] as const) {
      await setRole(guest, 'edit');
      const interrupted = beforeBatch(server, matching, () => setRole(guest, 'view'));
      const response = await send();
      const after = interrupted();
      await expectError(response, 403, 'view_only');
      expect(await dump()).toBe(after);
    }
  });
});

describe('取り違えと、前にいた人', () => {
  it('ほかの保管庫で同じ招待の ID を使っても、認める・取り消すは指した保管庫だけに効く', async () => {
    const { owner, guest, invite, request } = await withApplicant();
    expect((await guest.request(invite, request)).status).toBe(204);
    await guest.create();
    const made = await guest.newSharedInvite();
    const clash = { ...made, id: invite.id, body: { ...made.body, id: invite.id } };
    expect((await guest.sendInvite(clash)).status).toBe(204);
    expect((await guest.cancel(clash)).status).toBe(204);
    expect((await owner.shared()).invites).toMatchObject([{ id: invite.id }]);
    await owner.approve(invite.id);
    expect(await count('household_members', `vault_id = '${owner.vault}'`)).toBe(2);
    expect(await count('household_members', `vault_id = '${guest.vault}'`)).toBe(1);
  });

  it('招待の ID と、ほかの招待の探すための値を混ぜた申し込みは、どちらにも書かない', async () => {
    const { owner, guest, invite, request } = await withApplicant();
    const other = await owner.inviteAs();
    const before = await dump();
    await expectError(await guest.request(other, request), 404, 'not_found');
    expect(await dump()).toBe(before);
    expect((await guest.request(invite, request)).status).toBe(204);
  });

  it('外された人は、知らせを読めず、招待も作れない。戻ると、戻る前の知らせは返らない', async () => {
    const { server, owner, guest } = await setUpShared();
    await owner.create();
    await admit(owner, guest);
    const next = await guest.newSharedInvite();
    const rewrap = await guest.newSharedRewrap();
    await end(guest, owner.vault);
    await run("DELETE FROM vault_key_wraps WHERE holder_kind = 'member'");
    const before = await dump();
    for (const response of [
      await guest.browser.get(`${SHARED}/${owner.vault}/events`),
      await guest.sendInvite(next),
      await guest.rewrap(rewrap),
    ]) {
      await expectError(response, 404, 'not_found');
    }
    expect(await dump()).toBe(before);
    server.time += DAY;
    await admit(owner, guest);
    expect(await guest.events()).toHaveLength(1);
    expect(await owner.events()).toHaveLength(2);
  });

  it('招待は、切れる時刻ちょうどから、開けず、申し込めず、認められない', async () => {
    const { server, owner, guest, invite, request } = await withApplicant();
    expect((await guest.request(invite, request)).status).toBe(204);
    const approval = await owner.newApproval(invite.id);
    server.time += 7 * DAY - 1;
    expect((await guest.openInvite(invite.lookup)).status).toBe(200);
    server.time += 1;
    const before = await dump();
    for (const response of [
      await guest.openInvite(invite.lookup),
      await guest.request(invite, request),
    ]) {
      expect(response.status).not.toBe(204);
      expect(response.status).not.toBe(200);
    }
    expect((await owner.sendApproval(invite.id, approval)).status).not.toBe(204);
    expect(await dump()).toBe(before);
  });
});

describe('形の違う入力', () => {
  it('余分な項目、ない権限、違う形の ID と since は断り、何も書かない', async () => {
    const { owner, guest, invite, request } = await withApplicant();
    const made = await owner.newSharedInvite();
    expect((await guest.request(invite, request)).status).toBe(204);
    const approval = await owner.newApproval(invite.id);
    const household = await owner.newHousehold();
    const before = await dump();
    for (const response of [
      await owner.browser.post(invitesOf(owner.vault), { ...made.body, role: 'manager' }),
      await owner.browser.post(invitesOf(owner.vault), { ...made.body, role: undefined }),
      await owner.browser.post(invitesOf(owner.vault), { ...made.body, expiresAt: 9e15 }),
      await owner.sendApproval(invite.id, { ...approval, role: 'edit' } as typeof approval),
      await owner.browser.post(SHARED, { ...household, id: household.id.toUpperCase() }),
      await owner.browser.post(SHARED, { ...household, managerId: guest.id }),
      await owner.put(`${SHARED}/${owner.vault}/wrap`, null),
    ]) {
      await expectError(response, 400, 'invalid_request');
    }
    for (const query of ['since=-1', 'since=1e3', 'since=', `since=${'9'.repeat(16)}`, 'x=1']) {
      const response = await owner.browser.get(`${SHARED}/${owner.vault}/events?${query}`);
      await expectError(response, 400, 'invalid_request');
    }
    const upper = `${SHARED}/${owner.vault.toUpperCase()}/events`;
    await expectError(await owner.browser.get(upper), 404, 'not_found');
    expect(await dump()).toBe(before);
  });
});

describe('2 つの API を混ぜる', () => {
  it('前の API の「1 人 1 つ」は、新しい API で入った分も数える', async () => {
    const { owner, guest, others } = await setUpShared(3);
    const [other] = others;
    if (!other) throw new Error('unexpected');
    // 前の画面が作ったオーナー
    const single = await other.newHousehold();
    expect((await other.browser.post(HOUSEHOLD, single)).status).toBe(204);
    other.vault = single.id;
    const made = await other.invite();
    await owner.create();
    await admit(owner, guest, 'view');
    const before = await dump();
    const created = await guest.browser.post(HOUSEHOLD, await guest.newHousehold());
    await expectError(created, 409, 'already_in_household');
    const opened = await guest.browser.post(`${INVITES}/open`, { lookup: made.lookup });
    expect(opened.status).toBe(200);
    expect(await opened.json()).not.toHaveProperty('role');
    expect(await dump()).toBe(before);
    // 新しい API では、前の画面が作った招待にも申し込める
    await guest.join(made);
  });
});
