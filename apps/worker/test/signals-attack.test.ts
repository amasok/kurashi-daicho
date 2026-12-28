// リマインダーの合図を壊しにいく (docs/stage-8.md)
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  Browser,
  captureMail,
  count,
  dump,
  expectError,
  ORIGIN,
  register,
  Server,
  sessionOf,
} from './support/client.ts';
import { admit, setUp as setUpShared } from './support/household.ts';
import { beforeBatch } from './support/interrupt.ts';
import { Library, recordOf } from './support/library.ts';
import { meteredD1 } from './support/metered.ts';
import {
  addDevices,
  first,
  pushService,
  putDays,
  SUBSCRIPTION,
  send,
  subscribe,
} from './support/reminder.ts';
import { runDaily } from './support/reset.ts';
import {
  addSignal,
  at,
  complete,
  newSchedule,
  ON,
  receive,
  ringingOf,
  rowOf,
  SIGNALS,
  signalsOf,
  tick,
} from './support/signals.ts';

// サーバーの時計は、日本の 2026-12-26 12:00 から始まる
const ROUND = at('2026-12-26 07:15');

async function setUp(overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const sent = captureMail();
  const server = new Server({ ...ON, ...overrides });
  const { browser, account } = await register(server, sent);
  const vault = account.request.vault.id;
  const library = new Library(browser, account);
  return { sent, server, browser, account, vault, library, accountId: account.request.accountId };
}

/** 同じ Cookie を持つ、別のサーバーのブラウザ。割り込みの中の要求に使う */
function beside(browser: Browser): Browser {
  const server = new Server(ON);
  server.time = browser.server.time;
  const other = new Browser(server);
  for (const [name, value] of browser.cookies) other.cookies.set(name, value);
  return other;
}

const ok = async (response: Promise<Response>) => {
  expect((await response).status).toBe(204);
};

const raw = (browser: Browser, path: string, body: string, headers: Record<string, string> = {}) =>
  browser.send(path, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...headers },
    body,
  });

const sends = () =>
  env.DB.prepare('SELECT coalesce(sum(sends), 0) AS used FROM signal_counts').first<number>('used');

describe('信用できない入力', () => {
  it('おかしな「やった」は断り、何も書かない', async () => {
    const { browser, vault } = await setUp();
    const id = await addSignal(browser, vault);
    const path = `${SIGNALS}/${vault}/${id}/done`;
    const before = await dump();
    for (const body of [
      '',
      '{',
      'null',
      '[]',
      '{}',
      '{"through":null}',
      '{"through":"0"}',
      '{"through":-1}',
      '{"through":1.5}',
      '{"through":1e300}',
      '{"through":1e400}',
      '{"through":9007199254740993}',
      `{"through":${String(ROUND)},"doneThrough":1}`,
      // 日本の明日の回
      `{"through":${String(at('2026-12-27 00:00'))}}`,
    ]) {
      await expectError(await raw(browser, path, body), 400, 'invalid_request');
    }
    const outside = await raw(browser, path, `{"through":${String(ROUND)}}`, {
      Origin: 'https://evil.example',
    });
    expect(outside.status).toBe(403);
    for (const query of ['now=', 'now=0', 'now=true', 'now=1&x=1', 'x=1']) {
      await expectError(await browser.get(`${SIGNALS}?${query}`), 400, 'invalid_request');
    }
    expect(await dump()).toBe(before);
    // 端の値は、回がないので、何も書かずに終わる
    await ok(complete(browser, vault, id, 0));
    expect(await dump()).toBe(before);
  });

  it('おかしな決まりは、記録ごと断る', async () => {
    const { browser, vault, library } = await setUp();
    const id = await addSignal(browser, vault);
    const before = await dump();
    const uuid = () => crypto.randomUUID();
    const signals: unknown[] = [
      null,
      'daily',
      [],
      ...[
        { from: -1 },
        { from: 1.5 },
        { from: 8.64e15 },
        { from: '0' },
        { again: -1 },
        { again: 1.5 },
        { again: 1e300 },
        { time: '07:15\n' },
        { time: ' 07:15' },
        { to: 'me' },
        { to: ['all'] },
        { to: ["') OR 1=1 --"] },
        { to: Array.from({ length: 21 }, uuid) },
        { repeat: 'once', date: '2027-02-29' },
        { repeat: 'once', date: '10000-01-01' },
        { repeat: 'weekly', weekdays: [1, 1, 1, 1, 1, 1, 1, 1] },
        { repeat: 'weekly', weekdays: [-1] },
        { repeat: 'monthly', day: 0 },
        { repeat: 'monthly', day: 32 },
        { extra: 'x'.repeat(10_000) },
      ].map((fields) => newSchedule(fields)),
    ];
    for (const signal of signals) {
      const response = await library.put(id, 1, { signal: signal as never });
      expect([signal, response.status]).toEqual([signal, 400]);
    }
    expect(await dump()).toBe(before);
  });

  it('重なる相手と曜日は、1 つにまとめる。同じ中身なら、書いた数を足さない', async () => {
    const { browser, vault, library, accountId } = await setUp();
    const to = [accountId, accountId];
    const id = await addSignal(browser, vault, { repeat: 'weekly', weekdays: [6, 0, 6], to });
    expect(JSON.parse((await rowOf(id))?.schedule ?? '{}')).toMatchObject({
      weekdays: [0, 6],
      to: [accountId],
    });
    const signal = newSchedule({ repeat: 'weekly', weekdays: [0, 6], to: [accountId], day: 3 });
    await library.write(id, 1, { signal });
    expect(await env.DB.prepare('SELECT writes FROM signal_counts').first('writes')).toBe(1);
  });

  it('ほかの保管庫の記録の ID では、「やった」にできず、その合図も変わらない', async () => {
    const { owner, guest } = await setUpShared(2, ON);
    await owner.create();
    const hers = new Library(guest.browser, guest.account);
    const id = await addSignal(guest.browser, hers.vaultId);
    const row = await rowOf(id);
    const mine = new Library(owner.browser, owner.account).vaultId;
    for (const vault of [mine, owner.vault, hers.vaultId]) {
      await expectError(await complete(owner.browser, vault, id, ROUND), 404, 'not_found');
    }
    // 同じ ID を自分の保管庫に作っても、別の行になる
    await new Library(owner.browser, mine).write(id, 0, {
      signal: newSchedule({ time: '09:00' }),
    });
    const theirs = await env.DB.prepare('SELECT * FROM reminder_signals WHERE vault_id = ?')
      .bind(hers.vaultId)
      .first();
    expect(theirs).toEqual({ ...row, vault_id: hers.vaultId });
    for (const path of ["x' OR '1'='1", '%00', '..']) {
      expect((await complete(owner.browser, mine, path, ROUND)).status).toBe(404);
    }
  });
});

describe('権限', () => {
  it('「覚えない」端末は、書く・読む・「やった」ができ、受け取る宛先は持てない', async () => {
    const { sent, server, account, vault } = await setUp();
    const guest = new Browser(server);
    const session = await guest.signIn(sent);
    if (session.state === 'registration') throw new Error('unexpected');
    // 開く前は、どれもできない
    await expectError(await guest.get(SIGNALS), 403, 'forbidden');
    await expectError(await complete(guest, vault, crypto.randomUUID(), ROUND), 403, 'forbidden');
    const { authKey } = account.request;
    await sessionOf(await guest.post('/api/identity/unlock/auth-key', { authKey, device: null }));
    const id = await addSignal(guest, vault);
    expect((await signalsOf(guest)).vaults[0]?.signals).toHaveLength(1);
    expect((await ringingOf(guest)).deadlines).toBe(false);
    await ok(complete(guest, vault, id, ROUND));
    await expectError(await subscribe(guest, 'phone', [], { signals: true }), 403, 'forbidden');
  });

  it('無効な人・切り離した人・ログアウトした人・読むだけに下がった人の「やった」は、書かない', async () => {
    const { owner, guest } = await setUpShared(2, ON);
    await owner.create();
    await admit(owner, guest);
    const id = await addSignal(owner.browser, owner.vault, { to: [owner.id] });
    const his = `id = '${guest.id}'`;
    for (const [change, undo] of [
      [`disabled_at = 1`, `disabled_at = NULL`],
      [`detached_at = 1, detached_by = 'reset'`, `detached_at = NULL, detached_by = NULL`],
    ] as const) {
      await env.DB.prepare(`UPDATE accounts SET ${change} WHERE ${his}`).run();
      const before = await dump();
      expect((await complete(guest.browser, owner.vault, id, ROUND)).status).toBeGreaterThan(399);
      const put = new Library(guest.browser, owner.vault).put(crypto.randomUUID(), 0, {
        signal: newSchedule(),
      });
      expect((await put).status).toBeGreaterThan(399);
      expect(await dump()).toBe(before);
      await env.DB.prepare(`UPDATE accounts SET ${undo} WHERE ${his}`).run();
    }
    // 相手でない編集できる人は押せるが、見るだけに下がると押せない
    await env.DB.prepare("UPDATE household_members SET role = 'view' WHERE account_id = ?")
      .bind(guest.id)
      .run();
    await expectError(await complete(guest.browser, owner.vault, id, ROUND), 403, 'view_only');
    await ok(guest.browser.post('/api/identity/logout'));
    await expectError(
      await complete(guest.browser, owner.vault, id, ROUND),
      401,
      'unauthenticated',
    );
    expect((await rowOf(id))?.done_through).toBeNull();
  });

  it('確かめた後、書く前に外されたら、「やった」は書かない', async () => {
    const { server, owner, guest } = await setUpShared(2, ON);
    await owner.create();
    await admit(owner, guest);
    const id = await addSignal(owner.browser, owner.vault);
    const done = beforeBatch(server, /signal_counts/, () => owner.remove(guest));
    const response = await complete(guest.browser, owner.vault, id, ROUND);
    const between = done();
    await expectError(response, 404, 'not_found');
    expect(await dump()).toBe(between);
  });
});

it('確かめた後、書く前にログアウトしたら、「やった」は書かない', async () => {
  const { server, browser, vault } = await setUp();
  const id = await addSignal(browser, vault);
  const done = beforeBatch(server, /signal_counts/, () =>
    ok(beside(browser).post('/api/identity/logout')),
  );
  const response = await complete(browser, vault, id, ROUND);
  const between = done();
  await expectError(response, 401, 'unauthenticated');
  expect(await dump()).toBe(between);
});

describe('通知のサービスの失敗', () => {
  it.each([429, 500, 503])('%i なら印を残し、直った次の回で 1 通だけ届く', async (status) => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    await addSignal(browser, vault, { again: 0 });
    let answer = status;
    const push = pushService(() => answer);
    await tick(server, '2026-12-27 07:16');
    expect(push.arrived()).toEqual(['phone']);
    expect(await count('push_subscriptions', 'signaled_at IS NOT NULL')).toBe(1);
    answer = 201;
    await tick(server, '2026-12-27 07:31');
    await tick(server, '2026-12-27 07:46');
    expect(push.arrived()).toEqual(['phone']);
  });
});

describe('同時に動かす', () => {
  it('同じ送信の ID の書き込みが同時に届いても、合図は 1 つで、数も 1 つ', async () => {
    const { vault, library } = await setUp();
    const id = crypto.randomUUID();
    const write = { writeId: crypto.randomUUID(), record: recordOf(), signal: newSchedule() };
    const responses = await Promise.all([1, 2, 3].map(() => library.put(id, 0, write)));
    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(await count('reminder_signals', `vault_id = '${vault}'`)).toBe(1);
    expect(await env.DB.prepare('SELECT writes FROM signal_counts').first('writes')).toBe(1);
  });

  it('100 個目の取り合いと、1 日の最後の 1 回の取り合いは、1 つだけ通る', async () => {
    const { vault, library } = await setUp();
    await env.DB.prepare(
      "INSERT INTO reminder_signals WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 99) SELECT ?, 'r' || i, '{}', NULL, NULL, 0, NULL FROM n",
    )
      .bind(vault)
      .run();
    const add = () => library.put(crypto.randomUUID(), 0, { signal: newSchedule() });
    const responses = await Promise.all([add(), add(), add()]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409, 409]);
    expect([await count('reminder_signals'), await count('products')]).toEqual([100, 1]);
  });

  it.each([
    ['時刻を変える', { signal: newSchedule({ time: '08:30' }) }],
    ['消す', { deleted: true }],
  ] as const)('送る合図を読んだ後に%sと、古い決まりでは送らない', async (_, change) => {
    const { server, browser, vault, library } = await setUp();
    await receive(browser, 'phone');
    const id = await addSignal(browser, vault);
    const push = pushService();
    server.time = at('2026-12-27 07:16');
    const done = beforeBatch(server, /update "reminder_signals"/i, () =>
      new Library(beside(browser), library.vaultId).write(id, 1, change),
    );
    expect(await tick(server, '2026-12-27 07:16')).toEqual([]);
    done();
    expect(push.arrived()).toEqual([]);
    expect(await count('push_subscriptions', 'signaled_at IS NOT NULL')).toBe(0);
  });

  it('「やった」の途中で決まりが変わったら、読み直して、新しい決まりの次の回にする', async () => {
    const { server, browser, vault, library } = await setUp();
    const id = await addSignal(browser, vault);
    const signal = newSchedule({ time: '08:30' });
    const done = beforeBatch(server, /signal_counts/, () =>
      new Library(beside(browser), library.vaultId).write(id, 1, { signal }),
    );
    server.time = at('2026-12-27 12:00');
    await ok(complete(browser, vault, id, at('2026-12-27 07:15')));
    done();
    // 新しい決まりで、7:15 までにある回は、前の日の 8:30。27 日の回は過ぎているので、次は 28 日
    expect(await rowOf(id)).toMatchObject({
      done_through: at('2026-12-26 08:30'),
      next_at: at('2026-12-28 08:30'),
    });
  });

  it('送っている最中の「やった」と削除でも、次の回からは送らない', async () => {
    const { server, browser, vault, library } = await setUp();
    await receive(browser, 'phone');
    const [a, b] = [await addSignal(browser, vault), await addSignal(browser, vault)];
    const push = pushService(() => 503);
    await tick(server, '2026-12-27 07:16');
    push.arrived();
    await Promise.all([
      ok(complete(browser, vault, a, at('2026-12-27 07:15'))),
      library.write(b, 1, { deleted: true }),
    ]);
    expect(await tick(server, '2026-12-27 07:31')).toEqual([]);
    expect(await tick(server, '2026-12-27 08:16')).toEqual([]);
    expect(push.arrived()).toEqual([]);
  });
});

/** `failAt` 番目の D1 の呼び出しだけ失敗する */
function flaky(database: D1Database, failAt: number) {
  let calls = 0;
  const step = () => {
    calls += 1;
    if (calls === failAt) throw new Error('D1 is down');
  };
  const originals = new WeakMap<object, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      all: async () => (step(), await statement.all()),
      run: async () => (step(), await statement.run()),
      raw: async () => (step(), await statement.raw()),
      first: async () => (step(), await statement.first()),
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, statement);
    return wrapped;
  };
  const DB = {
    prepare: (query: string) => wrap(database.prepare(query)),
    batch: async (statements: D1PreparedStatement[]) => (
      step(),
      await database.batch(statements.map((each) => originals.get(each) ?? each))
    ),
  } as unknown as D1Database;
  return { DB, calls: () => calls };
}

describe('D1 が途中で失敗する', () => {
  // 読む、進める、署名を読む、結果を書く、署名を置く
  it.each([1, 2, 3, 4, 5])(
    '%i 番目で失敗しても、次の回で 1 通は届き、増えすぎない',
    async (failAt) => {
      const { server, browser, vault } = await setUp();
      await receive(browser, 'phone');
      const id = await addSignal(browser, vault, { again: 0 });
      const push = pushService();
      const { DB } = server.env;
      const broken = flaky(DB, failAt);
      server.env.DB = broken.DB;
      await tick(server, '2026-12-27 07:16');
      expect(broken.calls()).toBeGreaterThanOrEqual(failAt);
      server.env.DB = DB;
      await tick(server, '2026-12-27 07:31');
      await tick(server, '2026-12-27 07:46');
      // 送った後に結果を書けなかったときだけ、2 回届く
      expect(push.arrived()).toHaveLength(failAt === 4 ? 2 : 1);
      expect(await rowOf(id)).toMatchObject({ round_at: at('2026-12-27 07:15'), sent: 1 });
      expect(await count('push_subscriptions', 'signaled_at IS NULL')).toBe(1);
    },
  );

  it.each([1, 2, 3, 4])('「やった」の %i 番目で失敗したら、何も書かないか、全部書く', async (n) => {
    const { server, browser, vault } = await setUp();
    const id = await addSignal(browser, vault);
    const { DB } = server.env;
    server.env.DB = flaky(DB, n).DB;
    const response = await complete(browser, vault, id, ROUND);
    server.env.DB = DB;
    const row = await rowOf(id);
    const dones = await env.DB.prepare('SELECT sum(dones) AS n FROM signal_counts').first('n');
    expect([row?.done_through, dones]).toEqual(response.status === 204 ? [ROUND, 1] : [null, 0]);
  });
});

describe('1 つ前の版のデータ', () => {
  it('列を指定した古い書き方の宛先には、リマインダーを送らず、期限の通知は送る', async () => {
    const { server, browser, vault } = await setUp();
    await ok(subscribe(browser, 'phone'));
    await env.DB.prepare(
      'CREATE TABLE copy AS SELECT device_id, endpoint, endpoint_key_version, muted, last_sent_on, last_tried_at, failures, created_at FROM push_subscriptions',
    ).run();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM push_subscriptions'),
      env.DB.prepare(
        'INSERT INTO push_subscriptions (device_id, endpoint, endpoint_key_version, muted, last_sent_on, last_tried_at, failures, created_at) SELECT * FROM copy',
      ),
      env.DB.prepare('DROP TABLE copy'),
    ]);
    await ok(putDays(browser, vault, ['2026-12-27']));
    await addSignal(browser, vault);
    const push = pushService();
    await tick(server, '2026-12-27 07:16');
    expect(push.arrived()).toEqual([]);
    server.time = first('2026-12-27');
    await tick(server, '2026-12-27 07:23');
    expect(push.arrived()).toEqual(['phone']);
  });

  it('前の画面が登録し直すと、合図は送らなくなり、印が残っていても使わない', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    await addSignal(browser, vault);
    const push = pushService(() => 503);
    await tick(server, '2026-12-27 07:16');
    push.arrived();
    await ok(subscribe(browser, 'phone'));
    await tick(server, '2026-12-27 07:31');
    expect(push.arrived()).toEqual([]);
    await ok(send(browser, 'DELETE', SUBSCRIPTION));
  });

  it('記録が消えて残った合図は、送らず、問い合わせにも出ず、片付けで消えて枠が空く', async () => {
    const { server, browser, vault, library } = await setUp();
    await receive(browser, 'phone');
    const id = await addSignal(browser, vault);
    const push = pushService();
    // 前の版の Worker が消した
    await env.DB.prepare('UPDATE products SET deleted_at = 1 WHERE id = ?').bind(id).run();
    expect(await tick(server, '2026-12-27 07:16')).toEqual([]);
    expect(push.arrived()).toEqual([]);
    expect((await ringingOf(browser)).vaults).toEqual([{ id: vault, signals: [] }]);
    await runDaily(server, at('2026-12-28 03:23'));
    expect(await rowOf(id)).toBeNull();
    const next = await addSignal(browser, library.vaultId);
    expect(await count('reminder_signals')).toBe(1);
    expect(await rowOf(next)).not.toBeNull();
  });
});

describe('片付け', () => {
  it('生きている合図は、古くても、相手がいなくても、消さない', async () => {
    const { server, owner, guest } = await setUpShared(2, ON);
    await owner.create();
    await admit(owner, guest);
    const add = (fields: object) => addSignal(owner.browser, owner.vault, fields);
    const kept = [
      await add({}),
      await add({ repeat: 'weekly', weekdays: [1] }),
      await add({ repeat: 'monthly', day: 31 }),
      await add({ repeat: 'once', date: '2999-12-31' }),
      await add({ to: [guest.id] }),
    ];
    await owner.remove(guest);
    for (const day of ['2027-06-01', '2028-02-29', '2030-01-01']) {
      await runDaily(server, at(`${day} 03:23`));
    }
    for (const id of kept) expect(await rowOf(id)).not.toBeNull();
  });
});

describe('行の数と値の数', () => {
  it('共有の保管庫で、合図とファイルの重い書き込みや、送る・読む・押すを合わせても、1 文の値は 100 個まで', async () => {
    const metered = meteredD1(env.DB);
    const { server, owner, guest } = await setUpShared(2, { ...ON, DB: metered.DB });
    await owner.create();
    await admit(owner, guest);
    await receive(guest.browser, 'guest');
    const to = [guest.id, owner.id, ...Array.from({ length: 18 }, () => crypto.randomUUID())];
    const signal = newSchedule({ repeat: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6], to });
    const library = new Library(guest.browser, owner.vault);
    const id = await addSignal(guest.browser, owner.vault, signal);
    await library.write(id, 1, { signal: newSchedule({ to }) });
    await library.write(id, 2, { deleted: true });
    await library.write(id, 3, { signal });
    pushService();
    await tick(server, '2026-12-27 07:16');
    await signalsOf(guest.browser);
    await ringingOf(guest.browser);
    await ok(complete(guest.browser, owner.vault, id, at('2026-12-27 07:15')));
    await runDaily(server);
    expect(metered.mostValues()).toBeLessThanOrEqual(100);
  });

  it('送れない端末に送り直し続けても、書く行は、数えた 1 につき 2 行まで', async () => {
    const metered = meteredD1(env.DB);
    const { server, browser, vault, accountId } = await setUp({ DB: metered.DB });
    await addSignal(browser, vault, { again: 3 });
    const names = Array.from({ length: 70 }, (_, index) => `n${String(index)}`);
    await addDevices(accountId, names, '2026-12-26', 1);
    pushService((name) => (Number(name.slice(1)) % 2 === 0 ? 503 : 201));
    const before = metered.written();
    let ticks = 0;
    for (let time = at('2026-12-27 07:16'); time < at('2026-12-27 12:00'); time += 15 * 60_000) {
      server.time = time;
      await tick(server, new Date(time + 9 * 3_600_000).toISOString().slice(0, 16));
      ticks += 1;
    }
    const used = (await sends()) ?? 0;
    // 数の行は回ごとに 1 つ、署名の行は 1 つ
    expect(metered.written() - before).toBeLessThanOrEqual(2 * used + ticks + 1);
  });
});

it('切にしている間に時刻が過ぎた分は、入に戻しても、まとめて送らない', async () => {
  const { server, browser, vault } = await setUp();
  await receive(browser, 'phone');
  const id = await addSignal(browser, vault);
  const once = await addSignal(browser, vault, { repeat: 'once', date: '2026-12-27' });
  const push = pushService();
  Object.assign(server.env, { TODO_ENABLED: 'false' });
  await tick(server, '2026-12-27 07:16');
  Object.assign(server.env, { TODO_ENABLED: 'true' });
  await tick(server, '2026-12-30 12:01');
  expect(push.arrived()).toEqual([]);
  expect([(await rowOf(id))?.next_at, (await rowOf(once))?.next_at]).toEqual([
    at('2026-12-31 07:15'),
    null,
  ]);
});
