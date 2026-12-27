// 家族を作る・招く・参加するを、壊しにいく。割り込み、同時の操作、途中の失敗、混ぜた ID、境目
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { householdDependencies } from '../src/app/dependencies/household.ts';
import type { HouseholdDependencies, Proven } from '../src/contexts/household/application/ports.ts';
import { prove } from '../src/contexts/household/application/prove.ts';
import type { OpenSession } from '../src/contexts/identity/index.ts';
import { base64Url, captureMail, count, dump, expectError, type Server } from './support/client.ts';
import { Files } from './support/files.ts';
import {
  HOUSEHOLD,
  INVITES,
  type MadeInvite,
  newServer,
  OPEN,
  Person,
  welcome,
} from './support/household.ts';
import { Library, recordOf } from './support/library.ts';
import { Agent, beforeWrite, connect } from './support/mcp.ts';
import { DAY } from './support/reset.ts';

async function setUp(people = 2, overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const sent = captureMail();
  const server = newServer(overrides);
  const everyone: Person[] = [];
  for (let number = 0; number < people; number += 1) {
    everyone.push(await Person.register(server, sent, number));
  }
  const [manager, guest, ...others] = everyone;
  if (!manager || !guest) throw new Error('unexpected');
  return { sent, server, manager, guest, others };
}

const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();
const answer = async (response: Response) => [response.status, await response.json()];
const statuses = (responses: Response[]) => responses.map(({ status }) => status).sort();
const NOT_FOUND = [404, { error: 'not_found' }];

async function sessionFor(person: Person): Promise<OpenSession> {
  const row = await env.DB.prepare(
    "SELECT token_hash AS tokenHash, id, expires_at AS expiresAt FROM sessions WHERE state = 'open' AND account_id = ?",
  )
    .bind(person.id)
    .first<{ tokenHash: string; id: string; expiresAt: number }>();
  if (!row) throw new Error('no session');
  return {
    ...row,
    state: 'open',
    accountId: person.id,
    deviceId: null,
    verifiedBy: 'email-code',
    emailVerifiedAt: null,
  };
}

/** ミドルウェアが確かめて、証しを作った後の状態 */
interface Checked {
  readonly deps: HouseholdDependencies;
  readonly proven: Proven;
}

async function checked(server: Server, person: Person): Promise<Checked> {
  const deps = householdDependencies(server.env, () => server.time);
  return { deps, proven: await prove(deps, await sessionFor(person), person.authKey) };
}

const without = <Body extends { authKey: string }>({ authKey, ...rest }: Body) => {
  expect(authKey).toBeTruthy();
  return rest;
};

/** どの操作も、書けるところまで用意する */
async function stage() {
  const { server, manager, guest: member, others } = await setUp(5);
  const [waiting, visitor, founder] = others;
  if (!waiting || !visitor || !founder) throw new Error('unexpected');
  const { id } = await manager.create();
  await welcome(manager, member);
  const requested = await manager.invite();
  await waiting.join(requested);
  const open = await manager.invite();
  const bodies = {
    create: without(await founder.newHousehold()),
    rewrap: without(await member.newRewrap()),
    invite: { ...without((await manager.newInvite()).body), role: 'edit' as const },
    request: {
      ...without((await visitor.newRequest(open)).body),
      inviteId: open.id,
    },
    approve: { ...without(await manager.newApproval(requested.id)), inviteId: requested.id },
  };
  const operations = {
    create: [founder, ({ deps, proven }) => deps.single.households.create(bodies.create, proven)],
    rewrap: [
      member,
      ({ deps, proven }) => deps.single.households.rewrap(id, bodies.rewrap, proven),
    ],
    invite: [manager, ({ deps, proven }) => deps.single.invites.create(id, bodies.invite, proven)],
    cancel: [
      manager,
      ({ deps, proven }) =>
        deps.single.invites.cancel(proven.session, id, requested.id, proven.now),
    ],
    request: [visitor, ({ deps, proven }) => deps.single.invites.request(bodies.request, proven)],
    approve: [
      manager,
      ({ deps, proven }) => deps.single.invites.approve(id, bodies.approve, proven),
    ],
    find: [
      manager,
      async ({ deps, proven }) => {
        const found = await deps.single.reader.find(proven.session, 0, proven.now);
        return 'refusal' in found ? found.refusal : found.household;
      },
    ],
    open: [
      visitor,
      async ({ deps, proven }) => {
        const found = await deps.single.invites.open(proven.session, open.lookup, proven.now);
        return 'refusal' in found ? found.refusal : found.invite.id;
      },
    ],
  } satisfies Record<string, readonly [Person, (checked: Checked) => Promise<unknown>]>;
  return { server, manager, operations };
}

type Name = keyof Awaited<ReturnType<typeof stage>>['operations'];
const PROVEN: Name[] = ['create', 'rewrap', 'invite', 'request', 'approve'];
const EVERY: Name[] = [...PROVEN, 'cancel', 'find', 'open'];

describe('確かめた後の割り込み', () => {
  it('割り込みがなければ、どの操作も通る (下の試しが空振りしないこと)', async () => {
    const { server, operations } = await stage();
    for (const name of ['create', 'rewrap', 'invite', 'request', 'approve'] as const) {
      const [person, act] = operations[name];
      expect([name, await act(await checked(server, person))]).toEqual([name, 'done']);
    }
  });

  const on = (statement: string) => (person: Person) => run(statement, person.id);

  it.each([
    ['ログアウトした', on('DELETE FROM sessions WHERE account_id = ?'), 'unauthenticated'],
    [
      'セッションが切れた',
      on('UPDATE sessions SET expires_at = 1 WHERE account_id = ?'),
      'unauthenticated',
    ],
    ['無効にした', on('UPDATE accounts SET disabled_at = 1 WHERE id = ?'), 'unauthenticated'],
    [
      '退会した',
      on(
        "UPDATE accounts SET detached_at = 1798000000000, detached_by = 'withdrawal' WHERE id = ?",
      ),
      'unauthenticated',
    ],
    [
      '作り直した',
      on("UPDATE accounts SET detached_at = 1798000000000, detached_by = 'reset' WHERE id = ?"),
      'read-only',
    ],
    [
      '付け戻しで切り離した',
      on("UPDATE accounts SET detached_at = 1798000000000, detached_by = 'restore' WHERE id = ?"),
      'read-only',
    ],
  ])('%s後は、どの操作も断り、1 行も書かない', async (_, change, refusal) => {
    const { server, operations } = await stage();
    // どれも、割り込みの前に、確かめと証しを済ませておく
    const waiting: [Name, Person, () => Promise<unknown>][] = [];
    for (const name of EVERY) {
      const [person, act] = operations[name];
      const ready = await checked(server, person);
      waiting.push([name, person, () => act(ready)]);
    }
    for (const person of new Set(waiting.map(([, person]) => person))) await change(person);
    const before = await dump();
    for (const [name, , act] of waiting) {
      expect([name, await act()]).toEqual([name, refusal]);
    }
    expect(await dump()).toBe(before);
  });

  it('authKey が替わった後は、証しの要る操作はどれも書かない', async () => {
    const { server, operations } = await stage();
    for (const name of PROVEN) {
      const [person, act] = operations[name];
      const ready = await checked(server, person);
      await run("UPDATE accounts SET auth_key_hash = 'changed' WHERE id = ?", person.id);
      const before = await dump();
      expect([name, await act(ready)]).toEqual([name, 'proof-rejected']);
      expect(await dump()).toBe(before);
    }
  });

  it('管理者が交代した後は、前の管理者は招く・取り消す・認めるができない', async () => {
    const { server, manager, operations } = await stage();
    const ready = await checked(server, manager);
    await run('UPDATE households SET manager_id = ?', operations.rewrap[0].id);
    const before = await dump();
    for (const name of ['invite', 'cancel', 'approve'] as const) {
      expect([name, await operations[name][1](ready)]).toEqual([name, 'not-allowed']);
    }
    expect(await dump()).toBe(before);
  });

  it('鍵の版が進んだ後は、前の版で暗号化したものを書かない。招待は使えなくなる', async () => {
    const { server, operations } = await stage();
    const ready = new Map<Name, Checked>();
    const names = ['rewrap', 'invite', 'request', 'approve', 'open'] as const;
    for (const name of names) ready.set(name, await checked(server, operations[name][0]));
    await run("UPDATE vaults SET key_version = 2 WHERE kind = 'household'");
    const before = await dump();
    const outcomes: unknown[] = [];
    for (const name of names) {
      outcomes.push(await operations[name][1](ready.get(name) as Checked));
    }
    expect(outcomes).toEqual([
      'vault-key-changed',
      'vault-key-changed',
      'not-found',
      'not-found',
      'not-found',
    ]);
    expect(await dump()).toBe(before);
  });

  it('申し込んだ人が自分の家族を作った後に認めると、例外ではなく、ないものと同じに断る', async () => {
    const { manager, guest } = await setUp();
    await manager.create();
    const invite = await manager.invite();
    await guest.join(invite);
    const approval = await manager.newApproval(invite.id);
    await guest.create();
    const before = await dump();
    expect(await answer(await manager.sendApproval(invite.id, approval))).toEqual(NOT_FOUND);
    expect(await dump()).toBe(before);
  });

  it('招いた管理者が使えなくなった後は、開くことも申し込むこともできない', async () => {
    const { server, manager, operations } = await stage();
    const opening = await checked(server, operations.open[0]);
    const requesting = await checked(server, operations.request[0]);
    await run('UPDATE accounts SET disabled_at = 1 WHERE id = ?', manager.id);
    const before = await dump();
    expect(await operations.open[1](opening)).toBe('not-found');
    expect(await operations.request[1](requesting)).toBe('not-found');
    expect(await dump()).toBe(before);
  });
});

/** その文が来たら失敗させる。D1 の 1 つの文の失敗の代わり */
async function failing(event: string, send: () => Promise<Response>) {
  await run(`CREATE TRIGGER injected BEFORE ${event} BEGIN SELECT RAISE(ABORT, 'injected'); END`);
  const before = await dump();
  const response = await send();
  expect([event, response.status]).toEqual([event, 500]);
  expect([event, await dump()]).toEqual([event, before]);
  await run('DROP TRIGGER injected');
}

describe('batch の途中の失敗', () => {
  it('どの文で失敗しても、鍵の組も重さも含めて、何も残らない', async () => {
    const { manager, guest } = await setUp();
    const household = await manager.newHousehold();
    const create = () => manager.browser.post(HOUSEHOLD, household);
    for (const event of [
      'INSERT ON account_key_pairs',
      'INSERT ON vaults',
      'INSERT ON vault_key_wraps',
      'INSERT ON households',
      'INSERT ON household_members',
    ]) {
      await failing(event, create);
    }
    expect((await create()).status).toBe(204);

    const invite = await manager.newInvite();
    const sendInvite = () => manager.browser.post(INVITES, invite.body);
    await failing('INSERT ON household_invites', sendInvite);
    expect((await sendInvite()).status).toBe(204);

    const { body } = await guest.newRequest(invite);
    const request = () => guest.request(invite, body);
    for (const event of ['INSERT ON account_key_pairs', 'UPDATE ON household_invites']) {
      await failing(event, request);
    }
    expect((await request()).status).toBe(204);

    const approval = await manager.newApproval(invite.id);
    const approve = () => manager.sendApproval(invite.id, approval);
    for (const event of [
      'INSERT ON vault_key_wraps',
      'INSERT ON household_members',
      'UPDATE ON household_members',
      'INSERT ON household_events',
      'DELETE ON household_invites',
    ]) {
      await failing(event, approve);
    }
    expect((await approve()).status).toBe(204);

    const rewrap = await guest.newRewrap();
    const send = () => guest.rewrap(rewrap);
    for (const event of ['INSERT ON vault_key_wraps', 'DELETE ON vault_key_wraps']) {
      await failing(event, send);
    }
    expect((await send()).status).toBe(204);
  });

  it('知らせの ID が同じ時刻のものと重なると、認めるのを丸ごとやめる', async () => {
    const { server, manager, guest } = await setUp();
    const { id } = await manager.create();
    const invite = await manager.invite();
    await guest.join(invite);
    const approval = await manager.newApproval(invite.id);
    await run(
      "INSERT INTO household_events VALUES (?, ?, ?, 'joined', ?, 1, 'x')",
      id,
      server.time,
      approval.event.id,
      manager.id,
    );
    const before = await dump();
    expect((await manager.sendApproval(invite.id, approval)).status).toBe(500);
    expect(await dump()).toBe(before);
  });
});

describe('同時の操作', () => {
  it('鍵の組がまだない人が 2 つの招待に別々の鍵で申し込むと、1 つだけ通る', async () => {
    const { manager, guest } = await setUp();
    await manager.create();
    const invites = [await manager.invite(), await manager.invite()] as const;
    const bodies = [
      (await guest.newRequest(invites[0])).body,
      (await guest.newRequest(invites[1])).body,
    ] as const;
    const responses = await Promise.all([
      guest.request(invites[0], bodies[0]),
      guest.request(invites[1], bodies[1]),
    ]);
    expect(statuses(responses)).toEqual([204, 409]);
    const winner = responses[0].status === 204 ? 0 : 1;
    const loser = responses[1 - winner];
    if (!loser) throw new Error('unexpected');
    expect(await answer(loser)).toEqual([409, { error: 'key_pair_changed' }]);
    expect(await count('household_invites', 'requested_by IS NOT NULL')).toBe(1);
    expect((await guest.keyPair()).body).toEqual(bodies[winner].keyPair);
    // 作る 2 + 招く 1 × 2 + 申し込む 1
    expect(await count('household_counts', 'weight = 5')).toBe(1);
  });

  it('同じ鍵で 2 つの招待に申し込めても、認められるのは 1 つ', async () => {
    const { manager, guest } = await setUp();
    await manager.create();
    const invites = [await manager.invite(), await manager.invite()] as const;
    await guest.join(invites[0]);
    await guest.join(invites[1]);
    const approvals = [
      await manager.newApproval(invites[0].id),
      await manager.newApproval(invites[1].id),
    ] as const;
    const responses = await Promise.all([
      manager.sendApproval(invites[0].id, approvals[0]),
      manager.sendApproval(invites[1].id, approvals[1]),
    ]);
    expect(statuses(responses)).toEqual([204, 404]);
    expect([await count('household_members'), await count('household_events')]).toEqual([2, 1]);
    expect(await count('vault_key_wraps', "holder_kind = 'member'")).toBe(1);
  });

  it('自分の家族を作るのと認められるのが重なっても、入る家族は 1 つ', async () => {
    const { manager, guest } = await setUp();
    await manager.create();
    const invite = await manager.invite();
    await guest.join(invite);
    const approval = await manager.newApproval(invite.id);
    const own = await guest.newHousehold();
    const [approved, created] = await Promise.all([
      manager.sendApproval(invite.id, approval),
      guest.browser.post(HOUSEHOLD, own),
    ]);
    expect([
      [204, 409],
      [404, 204],
    ]).toContainEqual([approved.status, created.status]);
    expect(await count('household_members', `account_id = '${guest.id}'`)).toBe(1);
    const joined = approved.status === 204;
    expect(await count('households')).toBe(joined ? 1 : 2);
    expect(await count('vaults', "kind = 'household'")).toBe(joined ? 1 : 2);
    expect(await count('vault_key_wraps', "holder_kind = 'member'")).toBe(joined ? 1 : 0);
  });

  it('7 人の家族で 2 人を同時に認めても、8 人まで', async () => {
    const { manager, guest, others } = await setUp(9);
    await manager.create();
    for (const person of [guest, ...others.slice(0, 5)]) await welcome(manager, person);
    const applicants = others.slice(5);
    const invites: MadeInvite[] = [];
    for (const applicant of applicants) {
      const invite = await manager.invite();
      await applicant.join(invite);
      invites.push(invite);
    }
    const approvals = [];
    for (const { id } of invites) approvals.push([id, await manager.newApproval(id)] as const);
    const responses = await Promise.all(
      approvals.map(([id, body]) => manager.sendApproval(id, body)),
    );
    expect(statuses(responses)).toEqual([204, 409]);
    const refused = responses.find(({ status }) => status === 409);
    expect(refused && (await answer(refused))).toEqual([409, { error: 'household_full' }]);
    expect(await count('household_members')).toBe(8);
    expect(await count('vault_key_wraps', "holder_kind = 'member'")).toBe(7);
  }, 30_000);

  it('違う中身の包み直しを同時に送っても、自分の包みは 1 つ', async () => {
    const { manager, guest } = await setUp();
    await manager.create();
    await welcome(manager, guest);
    const bodies = [await guest.newRewrap(), await guest.newRewrap()];
    const responses = await Promise.all(bodies.map((body) => guest.rewrap(body)));
    expect(statuses(responses)).toEqual([204, 204]);
    const wraps = await env.DB.prepare(
      'SELECT holder_kind AS kind, wrap FROM vault_key_wraps WHERE holder_id = ? AND vault_id <> ?',
    )
      .bind(guest.id, guest.account.request.vault.id)
      .all<{ kind: string; wrap: string }>();
    expect(wraps.results).toHaveLength(1);
    expect(wraps.results[0]?.kind).toBe('account');
    expect(bodies.map(({ keyWrap }) => keyWrap)).toContain(wraps.results[0]?.wrap);
  });
});

describe('ほかの家族のものを混ぜる', () => {
  it('ほかの家族の招待・申し込み・保管庫を使っても書けず、ないものと同じ応答になる', async () => {
    const { manager, guest: rival, others } = await setUp(4);
    const [mine, theirs] = others;
    if (!mine || !theirs) throw new Error('unexpected');
    const home = await manager.create();
    const other = await rival.create();
    const [a, b] = [await manager.invite(), await rival.invite()];
    await mine.join(a);
    await theirs.join(b);
    const [own, foreign] = [await manager.newApproval(a.id), await rival.newApproval(b.id)];
    const product = await new Library(rival.browser, other.id).add();
    const unknown = crypto.randomUUID();
    const before = await dump();

    for (const [invite, body] of [
      [b.id, { ...foreign, authKey: manager.authKey }],
      [b.id, own],
      [a.id, { ...own, request: foreign.request }],
      [unknown, own],
    ] as const) {
      expect(await answer(await manager.sendApproval(invite, body))).toEqual(NOT_FOUND);
    }
    // 自分の「探すための値」と、ほかの招待の ID の組
    const { body } = await mine.newRequest(a);
    for (const id of [b.id, unknown]) {
      const response = await mine.browser.post(`${INVITES}/${id}/request`, body);
      expect(await answer(response)).toEqual(NOT_FOUND);
    }
    for (const vault of [other.id, unknown]) {
      const library = new Library(manager.browser, vault);
      expect((await library.put(product, 1)).status).toBe(404);
      expect((await library.put(crypto.randomUUID(), 0)).status).toBe(404);
      expect((await manager.browser.get(`/api/library/vaults/${vault}/products`)).status).toBe(404);
    }
    expect(await dump()).toBe(before);
    expect(home.id).not.toBe(other.id);
  });

  it('招待の ID は家族ごとで、ほかの家族と同じ ID でも招けて、互いに触らない', async () => {
    const { manager, guest: rival } = await setUp();
    await manager.create();
    await rival.create();
    const theirs = await rival.invite();
    const made = await manager.newInvite();
    const clashing = { ...made.body, id: theirs.id };
    expect((await manager.browser.post(INVITES, clashing)).status).toBe(204);
    expect((await manager.delete(`${INVITES}/${theirs.id}`)).status).toBe(204);
    expect((await rival.household()).invites.map(({ id }) => id)).toEqual([theirs.id]);
  });
});

describe('境目', () => {
  it('招待は、7 日の 1 ミリ秒前まで使え、ちょうど 7 日で使えない', async () => {
    const { server, manager, guest, others } = await setUp(3);
    const [late] = others;
    if (!late) throw new Error('unexpected');
    await manager.create();
    const start = server.time;
    const [first, second] = [await manager.invite(), await manager.invite()];
    await guest.join(first);
    const approval = await manager.newApproval(first.id);
    const { body } = await late.newRequest(second);

    server.time = start + 7 * DAY;
    const before = await dump();
    expect(await answer(await manager.sendApproval(first.id, approval))).toEqual(NOT_FOUND);
    expect(await answer(await late.openInvite(second.lookup))).toEqual(NOT_FOUND);
    expect(await answer(await late.request(second, body))).toEqual(NOT_FOUND);
    // 切れた後の、招く要求の送り直しは、作り直さない
    expect((await manager.browser.post(INVITES, first.body)).status).toBe(400);
    expect(await dump()).toBe(before);
    expect((await manager.household()).invites).toEqual([]);

    server.time -= 1;
    expect((await manager.household()).invites).toHaveLength(2);
    expect((await late.request(second, body)).status).toBe(204);
    expect((await manager.sendApproval(first.id, approval)).status).toBe(204);
  });

  it('1 日の重さは、UTC の 0 時ちょうどに数え直す', async () => {
    const { server, manager } = await setUp(2, { HOUSEHOLD_DAILY_LIMIT: '3' });
    server.time = Date.UTC(2026, 11, 26, 23, 59, 0);
    await manager.create();
    await manager.invite();
    server.time = Date.UTC(2026, 11, 26, 23, 59, 59, 999);
    const { body } = await manager.newInvite();
    await expectError(await manager.browser.post(INVITES, body), 429, 'daily_limit_reached');
    server.time += 1;
    expect((await manager.browser.post(INVITES, body)).status).toBe(204);
    expect(await count('household_counts', "day = '2026-12-27' AND weight = 1")).toBe(1);
    expect(await count('household_counts', "day = '2026-12-26' AND weight = 3")).toBe(1);
  });

  it.each([
    ['9', 429],
    ['10', 204],
  ])('認めるのは重さ 6。上限が %s なら %i', async (limit, status) => {
    const { manager, guest } = await setUp(2, { HOUSEHOLD_DAILY_LIMIT: limit });
    await manager.create();
    const invite = await manager.invite();
    await guest.join(invite);
    const approval = await manager.newApproval(invite.id);
    const before = await dump();
    expect((await manager.sendApproval(invite.id, approval)).status).toBe(status);
    expect((await dump()) === before).toBe(status === 429);
  });
});

/** 家族の製品と書類を 1 つずつ持つ家族に、guest が申し込んだところ */
async function withProduct() {
  const { server, manager, guest } = await setUp();
  const { id } = await manager.create();
  const mine = new Library(manager.browser, id);
  const file = await new Files(mine).upload();
  const product = await mine.add({ fileIds: [file] });
  const invite = await manager.invite();
  await guest.join(invite);
  const library = new Library(guest.browser, id);
  return { server, manager, guest, invite, product, file, library, files: new Files(library) };
}

describe('製品とエージェント', () => {
  it('申し込んだだけの人と、終わったメンバーは、書類も開けず、足せず、消せない', async () => {
    const { manager, guest, invite, product, file, library, files } = await withProduct();
    const refused = async () => {
      const before = await dump();
      for (const response of [
        await files.read(file),
        await files.status(file),
        await files.register(crypto.randomUUID(), 100),
        await files.remove(file),
        await library.purge(product, 1),
      ]) {
        expect(response.status).toBe(404);
      }
      expect(await dump()).toBe(before);
    };
    await refused();
    await manager.approve(invite.id);
    expect((await files.read(file)).status).toBe(200);
    await run('UPDATE household_members SET ended_at = 1 WHERE account_id = ?', guest.id);
    await refused();
  });

  it('鍵の版が違う書き込みは、家族の保管庫でも断る', async () => {
    const { manager, product } = await withProduct();
    const { id } = await manager.household();
    const library = new Library(manager.browser, id);
    await expectError(await library.put(product, 1, { keyVersion: 2 }), 409, 'vault_key_changed');
    await run('UPDATE vaults SET key_version = 2 WHERE id = ?', id);
    await expectError(await library.put(product, 1), 409, 'vault_key_changed');
    expect((await library.put(product, 1, { keyVersion: 2 })).status).toBe(200);
  });

  it('書く直前にメンバーでなくなると、製品を書かない', async () => {
    const { server, manager, guest, invite, product, library } = await withProduct();
    await manager.approve(invite.id);
    beforeWrite({ server }, () =>
      run('UPDATE household_members SET ended_at = 1 WHERE account_id = ?', guest.id),
    );
    const record = recordOf();
    expect((await library.put(product, 1, { record })).status).toBe(404);
    expect(await count('products', `record = '${record}' OR version <> 1`)).toBe(0);
  });

  it('メンバーのトークンが家族の保管庫を指していても、何も読めない', async () => {
    const { server, manager, guest, invite, library } = await withProduct();
    await manager.approve(invite.id);
    await guest.rewrap(await guest.newRewrap());
    const made = await connect(guest.browser, guest.account);
    const agent = new Agent(server, made.text);
    expect((await agent.call('search_products', {})).status).toBe(200);
    // 自分の包みがあるメンバーでも、家族の保管庫に向けたトークンは使えない
    await run('UPDATE agent_tokens SET vault_id = ?', library.vaultId);
    await run(
      "UPDATE vault_key_wraps SET vault_id = ? WHERE holder_kind = 'agent'",
      library.vaultId,
    );
    expect((await agent.call('search_products', {})).status).toBe(401);
  });
});

describe('見せないもの', () => {
  it('メンバー・申し込んだ人・ほかの家族の応答に、招待も、ほかの人の控えと包みも出ない', async () => {
    const { manager, guest: member, others } = await setUp(4);
    const [applicant, rival] = others;
    if (!applicant || !rival) throw new Error('unexpected');
    await manager.create();
    await welcome(manager, member);
    const invite = await manager.invite();
    const request = await applicant.join(invite);
    await rival.create();

    const stored = await env.DB.prepare('SELECT * FROM household_invites').first<
      Record<'lookup' | 'content' | 'secret' | 'request' | 'notes', string>
    >();
    if (!stored) throw new Error('unexpected');
    const own = await manager.household();
    const theirs = await member.household();
    const seen = async (person: Person) => (await person.browser.get(HOUSEHOLD)).text();

    // 申し込んだだけの人には、家族があることも返さない
    expect(JSON.parse(await seen(applicant))).toEqual({ enabled: true, household: null });
    const toMember = await seen(member);
    for (const hidden of [
      invite.id,
      stored.lookup,
      stored.content,
      stored.secret,
      stored.request,
      stored.notes,
      applicant.id,
      own.notes.content,
      own.keyWrap.wrap,
    ]) {
      expect(toMember).not.toContain(hidden);
    }
    const toManager = await seen(manager);
    for (const hidden of [stored.lookup, stored.notes, theirs.notes.content, theirs.keyWrap.wrap]) {
      expect(toManager).not.toContain(hidden);
    }
    const toRival = await seen(rival);
    for (const hidden of [own.id, manager.id, member.id, applicant.id, own.name.content]) {
      expect(toRival).not.toContain(hidden);
    }
    // 招待を開いた応答にも、秘密の暗号文・申し込み・控えは入れない
    const response = await applicant.browser.post(OPEN, { lookup: invite.lookup });
    const opened = await response.text();
    for (const hidden of [
      stored.secret,
      base64Url(invite.secret),
      request.content,
      request.notes.content,
      member.id,
    ]) {
      expect(opened).not.toContain(hidden);
    }
  });
});
