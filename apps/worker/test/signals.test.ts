// リマインダーの合図を、書く・送る・「やった」にする (docs/stage-8.md)
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import {
  Browser,
  captureMail,
  count,
  dump,
  expectError,
  register,
  Server,
} from './support/client.ts';
import { admit, setUp as setUpShared } from './support/household.ts';
import { beforeBatch } from './support/interrupt.ts';
import { Library, recordOf } from './support/library.ts';
import { addDevices, first, pushService, putDays, subscribe } from './support/reminder.ts';
import { DAY, runDaily } from './support/reset.ts';
import {
  addSignal,
  at,
  complete,
  HOUR,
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
const SENT = (sent: number, retry = 0) => [
  `pushes sent=${String(sent)} gone=0 retry=${String(retry)} refused=0`,
];

async function setUp(overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const sent = captureMail();
  const server = new Server({ ...ON, ...overrides });
  const { browser, account } = await register(server, sent);
  const vault = account.request.vault.id;
  const library = new Library(browser, account);
  return { sent, server, browser, account, vault, library, accountId: account.request.accountId };
}

/** 同じ Cookie で、設定だけを変えたサーバーに向ける */
function under(browser: Browser, overrides: Partial<Record<keyof Env, unknown>>): Browser {
  const server = new Server({ ...ON, ...overrides });
  server.time = browser.server.time;
  const user = new Browser(server);
  for (const [name, value] of browser.cookies) user.cookies.set(name, value);
  return user;
}

const ok = async (response: Promise<Response>) => {
  expect((await response).status).toBe(204);
};

describe('書く', () => {
  it('記録と一緒に書き、直し、消すと消える。戻すと、できる', async () => {
    const { browser, vault, library } = await setUp();
    const id = await addSignal(browser, vault);
    expect(await rowOf(id)).toMatchObject({ next_at: at('2026-12-27 07:15'), sent: 0 });
    expect(await signalsOf(browser)).toMatchObject({
      enabled: true,
      vaults: [{ id: vault, signals: [{ id, schedule: newSchedule(), doneThrough: null }] }],
    });

    await library.write(id, 1, { signal: newSchedule({ time: '08:00' }) });
    expect((await rowOf(id))?.next_at).toBe(at('2026-12-27 08:00'));
    // 1 つ前の画面で直しても、合図は変わらない
    await library.write(id, 2);
    expect((await rowOf(id))?.next_at).toBe(at('2026-12-27 08:00'));

    // 合図を付けずに消しても、合図を付けて消しても、行は消える
    await library.write(id, 3, { deleted: true });
    expect(await rowOf(id)).toBeNull();
    await library.write(id, 4, { signal: newSchedule() });
    expect(await rowOf(id)).not.toBeNull();
    await library.write(id, 5, { deleted: true, signal: newSchedule() });
    expect(await count('reminder_signals')).toBe(0);
  });

  it('記録が断られたら、合図も書かない。送り直しても 1 つだけ', async () => {
    const { browser, vault, library } = await setUp();
    const id = await addSignal(browser, vault);
    const before = await dump();
    const signal = newSchedule({ time: '09:00' });
    await expectError(await library.put(id, 0, { signal }), 409, 'version_conflict');
    expect(await dump()).toBe(before);
    const again = { writeId: crypto.randomUUID(), record: recordOf(), signal };
    await library.write(id, 1, again);
    const written = await dump();
    await library.write(id, 1, again);
    expect(await dump()).toBe(written);
  });

  it('完全に消すと、合図も消える', async () => {
    const { browser, vault, library } = await setUp();
    const id = await addSignal(browser, vault);
    await library.write(id, 1, { deleted: true });
    // 前の版の Worker が消して、残った行
    await env.DB.prepare('INSERT INTO reminder_signals VALUES (?, ?, ?, NULL, NULL, 0, 1)')
      .bind(vault, id, JSON.stringify(newSchedule()))
      .run();
    await ok(library.purge(id, 2));
    expect(await count('reminder_signals')).toBe(0);
  });

  it('ほかの保管庫へ移すと、合図は消え、移した先にもできない', async () => {
    const { owner } = await setUpShared(2, ON);
    await owner.create();
    const own = new Library(owner.browser, owner.account);
    const id = await addSignal(owner.browser, own.vaultId);
    const response = await own.move(id, own.newMove(new Library(owner.browser, owner.vault)));
    expect(response.status).toBeLessThan(300);
    expect(await count('reminder_signals')).toBe(0);
  });

  it('1 つの保管庫に 100 個まで。1 つ消すと足せ、戻すと断る', async () => {
    const { browser, vault, library } = await setUp();
    const id = await addSignal(browser, vault);
    await env.DB.prepare(
      "INSERT INTO reminder_signals WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 99) SELECT ?, 'r' || i, '{}', NULL, NULL, 0, NULL FROM n",
    )
      .bind(vault)
      .run();
    const before = await dump();
    const add = () => library.put(crypto.randomUUID(), 0, { signal: newSchedule() });
    await expectError(await add(), 409, 'too_many_reminders');
    expect(await dump()).toBe(before);
    // いまあるものは直せる
    await library.write(id, 1, { signal: newSchedule({ again: 3 }) });
    await library.write(id, 2, { deleted: true });
    expect((await add()).status).toBe(200);
    await expectError(
      await library.put(id, 3, { signal: newSchedule() }),
      409,
      'too_many_reminders',
    );
  });

  it('1 日の上限で断る。同じ決まりのままの直しと、消すことは、達していてもできる', async () => {
    const { browser, vault, library } = await setUp({ SIGNAL_WRITE_DAILY_LIMIT: '1' });
    const id = await addSignal(browser, vault);
    const other = newSchedule({ time: '09:00' });
    await expectError(await library.put(id, 1, { signal: other }), 429, 'daily_limit_reached');
    await library.write(id, 1, { signal: newSchedule() });
    await library.write(id, 2);
    await library.write(id, 3, { deleted: true });
    expect(await count('reminder_signals')).toBe(0);
    browser.server.time += DAY;
    await library.write(id, 4, { signal: other });
  });

  it('使えない決まりと、文の付いた決まりを断る', async () => {
    const { browser, vault, library } = await setUp();
    const id = await addSignal(browser, vault);
    for (const fields of [
      { time: '07:10' },
      { again: 9 },
      { to: ['x'] },
      { to: [] },
      { repeat: 'yearly' },
      { name: '植木に水をやる' },
      { hidesText: true },
    ]) {
      const signal = newSchedule(fields);
      await expectError(await library.put(id, 1, { signal }), 400, 'invalid_request');
    }
  });

  it('見るだけの人・ほかの人は、合図を書けない', async () => {
    const { owner, guest, others } = await setUpShared(3, ON);
    await owner.create();
    await admit(owner, guest, 'view');
    const put = ({ browser }: { browser: Browser }) =>
      new Library(browser, owner.vault).put(crypto.randomUUID(), 0, { signal: newSchedule() });
    await expectError(await put(guest), 403, 'view_only');
    for (const other of others) await expectError(await put(other), 404, 'not_found');
    expect(await count('reminder_signals')).toBe(0);
  });
});

describe('スイッチが切のとき', () => {
  const OFF = [
    { TODO_ENABLED: 'false' },
    { TODO_ENABLED: undefined },
    { REMINDER_ENABLED: 'false' },
  ];

  it.each(OFF)('%j なら、合図を断り、送らない。記録は書けて、消すと合図も消える', async (off) => {
    const { browser, vault } = await setUp();
    await receive(browser, 'phone');
    const id = await addSignal(browser, vault);
    const user = under(browser, off);
    const stopped = new Library(user, vault);
    await expectError(
      await stopped.put(id, 1, { signal: newSchedule() }),
      503,
      'signal_unavailable',
    );
    await expectError(
      await complete(user, vault, id, at('2026-12-26 12:00')),
      503,
      'signal_unavailable',
    );
    expect(await signalsOf(user)).toMatchObject({ enabled: false, vaults: [] });
    expect(await ringingOf(user)).toMatchObject({ enabled: false, vaults: [], deadlines: false });

    const push = pushService();
    const before = await dump();
    expect(await tick(user.server, '2026-12-27 07:16')).toEqual([]);
    expect([await dump(), push.arrived()]).toEqual([before, []]);
    user.server.time = browser.server.time;
    await stopped.write(id, 1);
    await stopped.write(id, 2, { deleted: true, signal: newSchedule() });
    expect(await count('reminder_signals')).toBe(0);
  });

  it('手元と、どちらの環境の設定でもない所でも、初めは切', () => {
    expect(env.TODO_ENABLED).toBe('false');
  });

  it('切なら、期限の通知は今までどおり送り、署名も合図の表も使わない', async () => {
    const { browser, vault, server } = await setUp({ TODO_ENABLED: 'false' });
    await ok(subscribe(browser, 'phone'));
    await ok(putDays(browser, vault, ['2026-12-27']));
    const push = pushService();
    server.time = first('2026-12-27');
    expect(await tick(server, '2026-12-27 07:23')).toEqual(SENT(1));
    expect(push.arrived()).toEqual(['phone']);
    for (const table of ['push_signatures', 'signal_counts', 'reminder_signals']) {
      expect(await count(table)).toBe(0);
    }
  });

  it.each(['IDENTITY_ENABLED', 'LIBRARY_ENABLED'])('%s が切でも送らない', async (name) => {
    const { browser, vault } = await setUp();
    await receive(browser, 'phone');
    await addSignal(browser, vault);
    const push = pushService();
    expect(await tick(under(browser, { [name]: 'false' }).server, '2026-12-27 07:16')).toEqual([]);
    expect(push.arrived()).toEqual([]);
  });
});

describe('送る', () => {
  it('時刻に送り、1 時間後に知らせ直し、次の日も送る', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    const id = await addSignal(browser, vault);
    const push = pushService();
    const sent: string[] = [];
    for (let time = at('2026-12-27 06:01'); time < at('2026-12-28 07:30'); time += HOUR / 4) {
      await tick(server, new Date(time + 9 * HOUR).toISOString().slice(0, 16).replace('T', ' '));
      if (push.arrived().length > 0) {
        sent.push(new Date(time + 9 * HOUR).toISOString().slice(5, 16));
      }
    }
    expect(sent).toEqual(['12-27T07:16', '12-27T08:16', '12-28T07:16']);
    expect(await rowOf(id)).toMatchObject({ round_at: at('2026-12-28 07:15'), sent: 1 });
    expect(await count('push_subscriptions', 'signaled_at IS NULL AND failures = 0')).toBe(1);
  });

  it('いくつの合図があっても 1 台に 1 通。Service Worker には、いま知らせているものを返す', async () => {
    const { server, browser, vault, library } = await setUp();
    await receive(browser, 'phone');
    const [a, b] = [await addSignal(browser, vault), await addSignal(browser, vault)];
    await addSignal(browser, vault, { time: '20:00' });
    await library.write(a, 1);
    const push = pushService();
    expect(await tick(server, '2026-12-27 07:16')).toEqual(SENT(1));
    expect(push.arrived()).toEqual(['phone']);
    const { vaults, deadlines } = await ringingOf(browser);
    expect(deadlines).toBe(false);
    expect(vaults.map(({ id }) => id)).toEqual([vault]);
    expect(new Set(vaults[0]?.signals)).toEqual(
      new Set([
        { id: a, version: 2 },
        { id: b, version: 1 },
      ]),
    );
    await ok(putDays(browser, vault, ['2026-12-27']));
    expect((await ringingOf(browser)).deadlines).toBe(true);
    // 最後の知らせから 1 時間たてば、もう返さない
    server.time = at('2026-12-27 09:16');
    expect((await ringingOf(browser)).vaults).toEqual([{ id: vault, signals: [] }]);
  });

  it('1 時間より遅れたものは送らずに進める。上限が戻った朝に、前の晩の分を送らない', async () => {
    const { server, browser, vault } = await setUp({ SIGNAL_SEND_DAILY_LIMIT: '2' });
    await receive(browser, 'phone');
    await addSignal(browser, vault, { time: '21:00', again: 0 });
    const late = await addSignal(browser, vault, { time: '22:00', again: 1 });
    const push = pushService();
    expect(await tick(server, '2026-12-26 21:01')).toEqual(SENT(1));
    push.arrived();
    // 上限に達したので、進めもしない
    expect(await tick(server, '2026-12-26 22:01')).toEqual([]);
    expect((await rowOf(late))?.next_at).toBe(at('2026-12-26 22:00'));
    // 日 (UTC) が替わる
    expect(await tick(server, '2026-12-27 09:01')).toEqual([]);
    expect(push.arrived()).toEqual([]);
    expect((await rowOf(late))?.next_at).toBe(at('2026-12-27 22:00'));
  });

  it('外した人・抜けた人・無効な人・外した端末・切った保管庫・古い画面・相手でない人には送らない', async () => {
    const { server, owner, guest, others } = await setUpShared(3, ON);
    const [other] = others;
    if (!other) throw new Error('unexpected');
    await owner.create();
    await admit(owner, guest);
    await admit(owner, other, 'view');
    for (const [person, name] of [
      [owner, 'owner'],
      [guest, 'guest'],
      [other, 'other'],
    ] as const) {
      await receive(person.browser, name);
    }
    await addSignal(owner.browser, owner.vault, { again: 0 });
    const push = pushService();
    const rewind = 'UPDATE reminder_signals SET round_at = NULL, sent = 0, next_at = ?';
    /** 書き替えて送った後、元に戻す */
    const sentWith = async (change = 'SELECT 1', undo = 'SELECT 1') => {
      await env.DB.prepare(change).run();
      await tick(server, '2026-12-27 07:16');
      await env.DB.prepare(undo).run();
      await env.DB.prepare(rewind).bind(at('2026-12-27 07:15')).run();
      return push.arrived();
    };
    const all = ['guest', 'other', 'owner'];
    const his = `account_id = '${guest.id}'`;
    const device = `device_id IN (SELECT id FROM devices WHERE ${his})`;
    const to = JSON.stringify([owner.id, other.id].sort());
    expect(await sentWith()).toEqual(all);
    for (const [change, undo] of [
      [
        `UPDATE household_members SET ended_at = 1 WHERE ${his}`,
        `UPDATE household_members SET ended_at = NULL WHERE ${his}`,
      ],
      [
        `UPDATE accounts SET disabled_at = 1 WHERE id = '${guest.id}'`,
        `UPDATE accounts SET disabled_at = NULL`,
      ],
      [
        `UPDATE accounts SET detached_at = 1, detached_by = 'reset' WHERE id = '${guest.id}'`,
        `UPDATE accounts SET detached_at = NULL, detached_by = NULL`,
      ],
      [`UPDATE devices SET removed_at = 1 WHERE ${his}`, `UPDATE devices SET removed_at = NULL`],
      [
        `UPDATE push_subscriptions SET signals = 0 WHERE ${device}`,
        `UPDATE push_subscriptions SET signals = 1`,
      ],
      [
        `UPDATE push_subscriptions SET muted = '["${owner.vault}"]' WHERE ${device}`,
        `UPDATE push_subscriptions SET muted = '[]'`,
      ],
      [
        `UPDATE reminder_signals SET schedule = json_set(schedule, '$.to', json('${to}'))`,
        `UPDATE reminder_signals SET schedule = json_set(schedule, '$.to', 'all')`,
      ],
    ] as const) {
      expect([change, await sentWith(change, undo)]).toEqual([change, ['other', 'owner']]);
      expect(await sentWith()).toEqual(all);
    }
    // 前の版の Worker が消した記録
    const [gone, back] = ['deleted_at = 1', 'deleted_at = NULL'];
    expect(await sentWith(`UPDATE products SET ${gone}`, `UPDATE products SET ${back}`)).toEqual(
      [],
    );
    expect(await sentWith('DELETE FROM products')).toEqual([]);
  });

  it('いまの合図に、その端末で切った保管庫のものを入れない', async () => {
    const { server, owner, guest } = await setUpShared(2, ON);
    await owner.create();
    await admit(owner, guest);
    await receive(guest.browser, 'guest');
    const id = await addSignal(owner.browser, owner.vault);
    pushService();
    await tick(server, '2026-12-27 07:16');
    const ringing = async () =>
      (await ringingOf(guest.browser)).vaults.find((vault) => vault.id === owner.vault);
    expect(await ringing()).toEqual({ id: owner.vault, signals: [{ id, version: 1 }] });
    await env.DB.prepare('UPDATE push_subscriptions SET muted = ?')
      .bind(JSON.stringify([owner.vault]))
      .run();
    // 開けることに変わりはない
    expect(await ringing()).toEqual({ id: owner.vault, signals: [] });
  });

  it('印を付けた後に外した人には、送り直さない', async () => {
    const { server, owner, guest } = await setUpShared(2, ON);
    await owner.create();
    await admit(owner, guest);
    await receive(guest.browser, 'guest');
    await addSignal(owner.browser, owner.vault);
    const push = pushService(() => 503);
    expect(await tick(server, '2026-12-27 07:16')).toEqual(SENT(0, 1));
    push.arrived();
    await env.DB.prepare('UPDATE household_members SET ended_at = 1 WHERE account_id = ?')
      .bind(guest.id)
      .run();
    expect(await tick(server, '2026-12-27 07:31')).toEqual([]);
    expect(push.arrived()).toEqual([]);
  });

  it('失敗したら次の回で送り直し、1 時間でやめる。続けて失敗しても、宛先は消えない', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    await addSignal(browser, vault, { again: 0 });
    const push = pushService(() => 500);
    const tries: number[] = [];
    for (let day = 0; day < 5; day++) {
      let tried = 0;
      for (let index = 0; index < 8; index++) {
        server.time = at('2026-12-27 07:16') + day * DAY + (index * HOUR) / 4;
        await tick(server, new Date(server.time + 9 * HOUR).toISOString().slice(0, 16));
        tried += push.arrived().length;
      }
      tries.push(tried);
    }
    expect(tries).toEqual([4, 4, 4, 4, 4]);
    expect(await count('push_subscriptions', 'failures = 0')).toBe(1);
  });

  it('410 なら宛先を消す', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    await addSignal(browser, vault);
    pushService(() => 410);
    await tick(server, '2026-12-27 07:16');
    expect(await count('push_subscriptions')).toBe(0);
  });

  it('送っても、期限の通知の印を変えない', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    await ok(putDays(browser, vault, ['2026-12-27']));
    await addSignal(browser, vault);
    const push = pushService();
    await tick(server, '2026-12-27 07:16');
    expect(push.arrived()).toEqual(['phone']);
    expect(await tick(server, '2026-12-27 07:23')).toEqual(SENT(1));
    expect(push.arrived()).toEqual(['phone']);
  });

  it('30 台を超えたら、残りは次の回で送る', async () => {
    const { server, browser, vault, accountId } = await setUp();
    await addSignal(browser, vault);
    const names = Array.from({ length: 40 }, (_, index) => `n${String(index)}`);
    await addDevices(accountId, names, '2026-12-26', 1);
    const push = pushService();
    expect(await tick(server, '2026-12-27 07:16')).toEqual(SENT(30));
    expect(await tick(server, '2026-12-27 07:31')).toEqual(SENT(10));
    expect(new Set(push.arrived()).size).toBe(40);
  });

  it('鍵が使えなければ、1 台も試さず、直れば次の回で送る', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    await addSignal(browser, vault);
    const push = pushService();
    const broken = under(browser, { VAPID_PRIVATE_KEY: 'x' }).server;
    expect(await tick(broken, '2026-12-27 07:16')).toEqual(['push_keys_unusable']);
    expect(push.arrived()).toEqual([]);
    expect(await tick(server, '2026-12-27 07:31')).toEqual(SENT(1));
  });

  it('同じ時刻の Cron が重なって呼ばれても、1 台に 1 通', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    await addSignal(browser, vault);
    const push = pushService();
    const other = under(browser, {}).server;
    // 片方が読んだ後、進める前に、もう片方が最後まで動く
    const done = beforeBatch(server, /update "reminder_signals"/i, () =>
      tick(other, '2026-12-27 07:16'),
    );
    await tick(server, '2026-12-27 07:16');
    done();
    expect(push.arrived()).toEqual(['phone']);
  });

  it('置いた署名を読めなくても、期限の通知を送る', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    await ok(putDays(browser, vault, ['2026-12-27']));
    const push = pushService();
    const { DB } = server.env;
    server.env.DB = {
      prepare: (query: string) => {
        if (/^select.*push_signatures/i.test(query)) throw new Error('D1 is down');
        return DB.prepare(query);
      },
      batch: (statements: D1PreparedStatement[]) => DB.batch(statements),
    } as unknown as D1Database;
    expect(await tick(server, '2026-12-27 07:23')).toEqual(SENT(1));
    expect(push.arrived()).toEqual(['phone']);
  });

  it('鍵が使えなければ、画面には使えないと答える', async () => {
    const { browser, vault } = await setUp();
    await addSignal(browser, vault);
    const broken = under(browser, { VAPID_PRIVATE_KEY: 'x' });
    expect(await signalsOf(broken)).toMatchObject({ enabled: false, vaults: [] });
  });

  it('署名は 8 時間使い回し、公開鍵が違えば使わない', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    await addSignal(browser, vault, { again: 3 });
    await addSignal(browser, vault, { time: '16:00' });
    pushService();
    const signature = () => env.DB.prepare('SELECT * FROM push_signatures').first();
    await tick(server, '2026-12-27 07:16');
    const made = await signature();
    expect(made).toMatchObject({ origin: 'https://web.push.apple.com' });
    await tick(server, '2026-12-27 08:16');
    expect(await signature()).toEqual(made);
    await env.DB.prepare("UPDATE push_signatures SET public_key = 'x'").run();
    await tick(server, '2026-12-27 09:16');
    const remade = await signature();
    expect(remade).toMatchObject({ public_key: made?.public_key });
    await tick(server, '2026-12-27 16:01');
    expect(await signature()).toEqual(remade);
    server.time = at('2026-12-27 18:00');
    await runDaily(server);
    expect(await count('push_signatures')).toBe(0);
  });
});

describe('「やった」', () => {
  it('知らせ直しを止め、次の回は送る。同じ回をもう 1 度送っても、何も書かない', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    const id = await addSignal(browser, vault);
    const push = pushService();
    await tick(server, '2026-12-27 07:16');
    push.arrived();
    const round = at('2026-12-27 07:15');
    await ok(complete(browser, vault, id, round));
    expect(await signalsOf(browser)).toMatchObject({
      vaults: [{ signals: [{ id, doneThrough: round }] }],
    });
    expect((await ringingOf(browser)).vaults).toEqual([{ id: vault, signals: [] }]);
    const before = await dump();
    await ok(complete(browser, vault, id, round));
    await ok(complete(browser, vault, id, round - DAY));
    expect(await dump()).toBe(before);
    expect(await tick(server, '2026-12-27 08:16')).toEqual([]);
    expect(await tick(server, '2026-12-28 07:16')).toEqual(SENT(1));
  });

  it('印を付けた後の「やった」で、送り直しも止まる', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    const id = await addSignal(browser, vault);
    const push = pushService(() => 503);
    await tick(server, '2026-12-27 07:16');
    push.arrived();
    await ok(complete(browser, vault, id, at('2026-12-27 07:15')));
    expect(await tick(server, '2026-12-27 07:31')).toEqual([]);
    expect(push.arrived()).toEqual([]);
  });

  it('時刻の来た合図を読んだ後に押されても、送らない', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    const id = await addSignal(browser, vault);
    const push = pushService();
    server.time = at('2026-12-27 07:16');
    const { DB } = server.env;
    let batches = 0;
    const pressing = under(browser, {
      DB: {
        prepare: (query: string) => DB.prepare(query),
        batch: async (statements: D1PreparedStatement[]) => {
          batches += 1;
          if (batches === 2) await ok(complete(browser, vault, id, at('2026-12-27 07:15')));
          return DB.batch(statements);
        },
      },
    });
    expect(await tick(pressing.server, '2026-12-27 07:16')).toEqual([]);
    expect(batches).toBe(2);
    expect(push.arrived()).toEqual([]);
    expect(await rowOf(id)).toMatchObject({ round_at: null, next_at: at('2026-12-28 07:15') });
  });

  it('同時に押しても、どちらも成功し、新しいほうが残る', async () => {
    const { server, browser, vault } = await setUp();
    const id = await addSignal(browser, vault);
    server.time = at('2026-12-28 12:00');
    const [old, latest] = [at('2026-12-27 07:15'), at('2026-12-28 07:15')];
    await Promise.all(
      [old, latest, latest, old].map((round) => ok(complete(browser, vault, id, round))),
    );
    expect((await rowOf(id))?.done_through).toBe(latest);
  });

  it('遅れて届いた前の回の分で、いまの回を消さない', async () => {
    const { server, browser, vault } = await setUp();
    await receive(browser, 'phone');
    const id = await addSignal(browser, vault);
    pushService();
    await tick(server, '2026-12-28 07:16');
    await ok(complete(browser, vault, id, at('2026-12-27 07:15')));
    expect((await ringingOf(browser)).vaults[0]?.signals).toHaveLength(1);
    expect(await tick(server, '2026-12-28 08:16')).toEqual(SENT(1));
  });

  it('今日のこれからの回は押せ、明日の回は断る', async () => {
    const { browser, vault } = await setUp();
    const id = await addSignal(browser, vault, { time: '23:45' });
    await expectError(
      await complete(browser, vault, id, at('2026-12-27 00:00')),
      400,
      'invalid_request',
    );
    await ok(complete(browser, vault, id, at('2026-12-26 23:45')));
    expect((await rowOf(id))?.next_at).toBe(at('2026-12-27 23:45'));
  });

  it('見るだけの人は、自分あてだけ押せる。ほかの人と、外した人には、ないものにする', async () => {
    const { owner, guest, others } = await setUpShared(3, ON);
    await owner.create();
    await admit(owner, guest, 'view');
    const round = at('2026-12-26 07:15');
    const add = (to: unknown) => addSignal(owner.browser, owner.vault, { to });
    const [everyone, mine, his] = [await add('all'), await add([guest.id]), await add([owner.id])];
    const press = ({ browser }: { browser: Browser }, id: string) =>
      complete(browser, owner.vault, id, round);
    await ok(press(guest, everyone));
    await ok(press(guest, mine));
    await expectError(await press(guest, his), 403, 'view_only');
    // 編集できる人は、相手でなくても押せる
    await ok(press(owner, mine));
    for (const other of others) await expectError(await press(other, everyone), 404, 'not_found');
    await expectError(await press(owner, crypto.randomUUID()), 404, 'not_found');
    // 自分あてのものだけを、いまの合図として返す
    await env.DB.prepare('UPDATE reminder_signals SET round_at = ?, sent = 1, done_through = NULL')
      .bind(owner.browser.server.time)
      .run();
    const ringing = (await ringingOf(guest.browser)).vaults.find(({ id }) => id === owner.vault);
    expect(new Set(ringing?.signals.map(({ id }) => id))).toEqual(new Set([everyone, mine]));

    await env.DB.prepare('UPDATE household_members SET ended_at = 1 WHERE account_id = ?')
      .bind(guest.id)
      .run();
    await expectError(await press(guest, everyone), 404, 'not_found');
    for (const { vaults } of [await signalsOf(guest.browser), await ringingOf(guest.browser)]) {
      expect(vaults.map(({ id }) => id)).not.toContain(owner.vault);
    }
  });

  it('1 日の上限で断る', async () => {
    const { browser, vault } = await setUp({ SIGNAL_DONE_DAILY_LIMIT: '1' });
    const [a, b] = [await addSignal(browser, vault), await addSignal(browser, vault)];
    const round = at('2026-12-26 07:15');
    await ok(complete(browser, vault, a, round));
    await expectError(await complete(browser, vault, b, round), 429, 'daily_limit_reached');
    await ok(complete(browser, vault, a, round));
  });

  it('時刻を変えても済んだ回は残り、相手だけを変えても、同じ回をもう 1 度は送らない', async () => {
    const { server, browser, vault, library, accountId } = await setUp();
    await receive(browser, 'phone');
    const id = await addSignal(browser, vault);
    const push = pushService();
    await tick(server, '2026-12-27 07:16');
    push.arrived();
    await library.write(id, 1, { signal: newSchedule({ to: [accountId] }) });
    expect(await tick(server, '2026-12-27 07:31')).toEqual([]);
    expect(await tick(server, '2026-12-27 08:16')).toEqual(SENT(1));
    await ok(complete(browser, vault, id, at('2026-12-27 07:15')));
    const signal = newSchedule({ time: '08:30', from: server.time });
    await library.write(id, 2, { signal });
    expect((await rowOf(id))?.done_through).toBe(at('2026-12-27 07:15'));
    expect(await tick(server, '2026-12-27 08:31')).toEqual(SENT(1));
  });
});

describe('読む', () => {
  it('セッションがなければ断り、おかしな問い合わせも断る', async () => {
    const { server, browser, vault } = await setUp();
    const stranger = new Browser(server);
    await expectError(await stranger.get(SIGNALS), 401, 'unauthenticated');
    await expectError(
      await complete(stranger, vault, crypto.randomUUID(), 0),
      401,
      'unauthenticated',
    );
    await expectError(await browser.get(`${SIGNALS}?now=2`), 400, 'invalid_request');
    await expectError(await complete(browser, 'x', 'y', 0), 404, 'not_found');
  });

  it('後の版が書いた決まりは null で返し、ほかを止めない', async () => {
    const { server, browser, vault } = await setUp();
    const [a, b] = [await addSignal(browser, vault), await addSignal(browser, vault)];
    await env.DB.prepare(
      `UPDATE reminder_signals SET schedule = '{"repeat":"yearly","to":"all"}' WHERE record_id = ?`,
    )
      .bind(a)
      .run();
    const { signals = [] } = (await signalsOf(browser)).vaults[0] ?? {};
    expect(signals.find(({ id }) => id === a)?.schedule).toBeNull();
    expect(signals.find(({ id }) => id === b)?.schedule).toEqual(newSchedule());
    pushService();
    expect(await tick(server, '2026-12-27 07:16')).toEqual([]);
    expect((await rowOf(b))?.sent).toBe(1);
    // 止めずに、次の日にまた見る。「やった」も、済んだことにしない
    expect((await rowOf(a))?.next_at).toBe(at('2026-12-28 07:16'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await complete(browser, vault, a, server.time)).status).toBe(500);
    expect((await rowOf(a))?.done_through).toBeNull();
  });
});

it('片付けは、記録のない合図と、済んで 30 日たった 1 回だけのものと、前の日の数を消す', async () => {
  const { server, browser, vault } = await setUp();
  const [daily, gone, once] = [
    await addSignal(browser, vault),
    await addSignal(browser, vault),
    await addSignal(browser, vault, { repeat: 'once', date: '2026-12-27' }),
  ];
  await env.DB.prepare('UPDATE products SET deleted_at = 1 WHERE id = ?').bind(gone).run();
  await runDaily(server, at('2027-01-26 03:23'));
  expect(await rowOf(daily)).not.toBeNull();
  expect(await rowOf(gone)).toBeNull();
  expect(await rowOf(once)).not.toBeNull();
  await runDaily(server, at('2027-01-27 03:23'));
  expect([await rowOf(once), await count('signal_counts')]).toEqual([null, 0]);
});
