// 期限の通知の端末の側を、壊しにいく。サーバーとブラウザは偽物。製品は架空のもの
import type { Product } from '@torisetsu/domain/library';
import { describe, expect, it, vi } from 'vitest';
import { followReminder } from '../src/app/follow-reminder.ts';
import type { Identity } from '../src/contexts/identity/index.ts';
import type { Library } from '../src/contexts/library/index.ts';
import type { ReminderErrorCode } from '../src/contexts/reminder/application/ports.ts';
import type { Reminder } from '../src/contexts/reminder/index.ts';
import {
  reminderApi,
  reminderError,
} from '../src/contexts/reminder/infrastructure/reminder-api.ts';
import { reminderMemory } from '../src/contexts/reminder/infrastructure/reminder-memory.ts';
import { CODE, FakeBrowser } from './support/fakes.ts';
import { SignalServer } from './support/signals.ts';
import { DAY, Device, HANAKO, MINE, product, SHARED, type Step } from './support/reminder.ts';

const TARO = { accountId: 'taro', remembered: true };
const nothingKept = (device: Device) => {
  expect([device.target, device.kept]).toEqual([null, null]);
};

/** ログアウト。鍵が端末から消えて、画面が閉じる */
function signOut(device: Device, reminder: Reminder) {
  device.remembered = [];
  reminder.close();
  return reminder.tidy();
}

describe('途中で閉じる', () => {
  it.each(['subscribe', 'put'] as const)(
    '入れている途中 (%s) でログアウトしても、宛先も印も残らない',
    async (step) => {
      const device = new Device();
      const reminder = await device.open();
      const gate = device.hold(step);
      const turning = reminder.turnOn();
      await gate.reached;
      const tidying = signOut(device, reminder);
      gate.release();
      await Promise.all([turning, tidying]);
      await device.idle();
      nothingKept(device);
      expect(reminder.state()).toMatchObject({ status: 'unknown', on: false, busy: false });
      expect(device.sent).toEqual([]);
    },
  );

  it('聞いている途中でログアウトしたら、宛先を作り直さない', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.row = null;
    const gate = device.hold('load');
    const refreshing = reminder.refresh();
    await gate.reached;
    const tidying = signOut(device, reminder);
    gate.release();
    await Promise.all([refreshing, tidying]);
    await device.idle();
    nothingKept(device);
    expect([device.made, device.puts, device.row]).toEqual([1, 1, null]);
  });

  it('聞いている途中で閉じたら、後から届いた答えで画面を変えない', async () => {
    const device = new Device();
    device.publicKey = null;
    const reminder = device.tab();
    reminder.open(HANAKO);
    const gate = device.hold('load');
    const refreshing = reminder.refresh();
    await gate.reached;
    reminder.close();
    gate.release();
    await refreshing;
    expect(reminder.state().status).toBe('unknown');
  });

  it('入れる順番を待つ間にログアウトしたら、宛先を作らない', async () => {
    const device = new Device();
    const reminder = await device.open();
    const gate = device.hold('load');
    const refreshing = reminder.refresh();
    await gate.reached;
    const turning = reminder.turnOn();
    // 許可の答えを受け取り、順番を待つところまで進める
    await Promise.resolve();
    await Promise.resolve();
    const tidying = signOut(device, reminder);
    gate.release();
    await Promise.all([refreshing, turning, tidying]);
    await device.idle();
    expect([device.made, device.puts]).toEqual([0, 0]);
    nothingKept(device);
  });

  it('日を送っている途中でログアウトしたら、次の保管庫は送らない', async () => {
    const device = new Device();
    device.wanted.add(MINE).add(SHARED);
    device.vaults.push(device.vault(SHARED, 3, product('2027-06-30')));
    const reminder = device.tab();
    reminder.open(HANAKO);
    const gate = device.hold('days');
    void reminder.refresh();
    await gate.reached;
    const tidying = signOut(device, reminder);
    gate.release();
    await tidying;
    await device.idle();
    expect(device.sent.map(([id]) => id)).toEqual([MINE]);
    nothingKept(device);
  });

  it('切っている途中で別の人が開いても、次の人の状態を変えない', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    const gate = device.hold('drop');
    const turning = reminder.turnOff();
    await gate.reached;
    device.remembered = ['taro'];
    reminder.close();
    reminder.open(TARO);
    const refreshing = reminder.refresh();
    gate.release();
    await Promise.all([turning, refreshing]);
    await device.idle();
    expect(reminder.state()).toMatchObject({ status: 'ready', on: false, busy: false });
    expect([device.target, device.row, device.kept?.device ?? null]).toEqual([null, null, null]);
  });

  it('保管庫を切り替えている途中でログアウトしても、宛先も印も残らない', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    const gate = device.hold('put');
    reminder.mute(SHARED, true);
    await gate.reached;
    reminder.mute(MINE, true);
    const tidying = signOut(device, reminder);
    gate.release();
    await tidying;
    await device.idle();
    nothingKept(device);
    expect(device.puts).toBe(2);
  });

  it('宛先を捨てられなければ印を残し、次に片付ける', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.dropFails = true;
    await signOut(device, reminder);
    expect(device.kept?.accountId).toBe('hanako');
    expect(device.target).not.toBeNull();
    device.dropFails = false;
    await reminder.tidy();
    nothingKept(device);
  });

  it('捨てられないまま次の人が開いても、前の人の宛先は登録せず、入れるときは作り直す', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.dropFails = true;
    device.row = null;
    await signOut(device, reminder);
    device.remembered = ['taro'];
    const next = await device.open(TARO);
    expect([next.state().on, device.row, device.puts]).toEqual([false, null, 1]);
    device.dropFails = false;
    await next.turnOn();
    await device.idle();
    expect(device.row).toEqual({ endpoint: `${device.host}2`, muted: [] });
  });
});

describe('2 つのタブ', () => {
  it('同時に開いても、消された宛先の登録し直しは 1 回', async () => {
    const device = new Device();
    await device.subscribed();
    device.row = null;
    const tabs = [device.tab(), device.tab()];
    for (const tab of tabs) tab.open(HANAKO);
    await Promise.all(tabs.map((tab) => tab.refresh()));
    await device.idle();
    expect([device.puts, device.made]).toEqual([2, 2]);
    expect(tabs.map((tab) => tab.state().broken)).toEqual([false, false]);
  });
});

describe('サーバーの答え', () => {
  const CODES: ReminderErrorCode[] = [
    'unauthenticated',
    'read-only',
    'outdated',
    'daily-limit',
    'too-many-requests',
    'trouble',
    'unreachable',
    'closed',
  ];

  it.each(CODES)('どの要求も %s でも、繰り返し続けない', async (code) => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.row = null;
    device.wanted.add(MINE);
    device.current.clear();
    device.refusals.put = device.refusals.days = device.refusals.remove = code;
    const before = [device.loads, device.puts, device.dayCalls];
    await reminder.refresh();
    await device.idle();
    for (let time = 0; time < 5; time += 1) reminder.deliver();
    await device.idle();
    const [loads = 0, puts = 0, days = 0] = before;
    expect(device.loads).toBe(loads + 1);
    expect(device.puts).toBe(puts + 1);
    expect(device.dayCalls - days).toBeLessThanOrEqual(1);
    expect(reminder.state()).toMatchObject({ status: 'ready', on: true, broken: true });
  });

  it('入れるときに応答だけを失ったら、宛先を捨てて、次に開いたときにサーバーの行も消す', async () => {
    const device = new Device();
    device.lost.add('put');
    const reminder = await device.subscribed();
    expect(reminder.state()).toMatchObject({ on: false, problem: 'unreachable' });
    expect([device.target, device.kept?.device]).toEqual([null, null]);
    device.lost.clear();
    await device.open();
    expect(device.row).toBeNull();
  });

  it.each(['put', 'days'] as const satisfies Step[])(
    '応答を失い続けても、1 回聞くごとに書くのは 1 回まで: %s',
    async (step) => {
      const device = new Device();
      device.wanted.add(MINE);
      const reminder = await device.subscribed();
      device.row = null;
      device.current.clear();
      device.lost.add(step);
      const count = () => (step === 'put' ? device.puts : device.dayCalls);
      const before = count();
      for (let time = 0; time < 3; time += 1) {
        await reminder.refresh();
        await device.idle();
        if (step === 'put') device.row = null;
        else device.current.clear();
      }
      expect(count() - before).toBe(3);
    },
  );

  it('宛先を書く上限は、次の日 (UTC) まで守る', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.row = null;
    device.refusals.put = 'daily-limit';
    device.time = Date.parse('2026-12-28T23:59:59Z');
    await reminder.refresh();
    delete device.refusals.put;
    await reminder.refresh();
    expect(device.puts).toBe(2);
    device.time += 1000;
    await reminder.refresh();
    expect(device.puts).toBe(3);
  });
});

describe('記録の番号と、数', () => {
  it('復元で世代が替わって番号が戻っても、送り直す。古い世代の端末が断られても繰り返さない', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.vaults = [{ ...device.vault(MINE, 1, product('2027-03-31')), generation: 2 }];
    reminder.deliver();
    await device.idle();
    expect(device.sent.slice(1)).toEqual([[MINE, 1, ['2027-03-24']]]);
    device.refusals.days = 'outdated';
    device.vaults = [device.vault(MINE, 9, product('2027-03-31'))];
    reminder.deliver();
    await device.idle();
    reminder.deliver();
    await device.idle();
    expect(device.dayCalls).toBe(3);
  });

  it('時計が戻って前の日になっても、比べ直すだけで、繰り返さない', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.time -= DAY;
    reminder.deliver();
    await device.idle();
    reminder.deliver();
    await device.idle();
    expect(device.dayCalls).toBe(1);
  });

  it('数千件でも順番を譲り、譲っている間にログアウトしたら送らない', async () => {
    const device = new Device();
    device.wanted.add(MINE);
    const many: Product[] = Array.from({ length: 3000 }, () => product('2027-03-31'));
    // 読むたびに 1 ミリ秒進む
    let ticks = device.time;
    const clock = () => (ticks += 1);
    let pauses = 0;
    const reminder: Reminder = device.tab({
      now: clock,
      pause: () => {
        pauses += 1;
        if (pauses === 3) reminder.close();
        return Promise.resolve();
      },
    });
    device.vaults = [device.vault(MINE, 5, ...many)];
    reminder.open(HANAKO);
    await reminder.refresh();
    await device.idle();
    expect(pauses).toBeGreaterThan(3);
    expect(device.dayCalls).toBe(0);
  });

  it('1 つの保管庫の記録を読めなくても、失敗し続けず、次の機会に他の保管庫を送る', async () => {
    const device = new Device();
    device.wanted.add(MINE).add(SHARED);
    const broken = vi.fn(() => {
      throw new Error('読めない');
    });
    device.vaults = [
      { ...device.vault(MINE, 5), products: broken },
      device.vault(SHARED, 3, product('2027-06-30')),
    ];
    const reminder = await device.open();
    reminder.deliver();
    await device.idle();
    expect(broken).toHaveBeenCalledTimes(1);
    expect(device.sent.map(([id]) => id)).toEqual([SHARED]);
  });
});

describe('サーバーの応答の形と、端末の中身', () => {
  const ok = { enabled: true, publicKey: 'key', subscription: null, vaults: [] };

  it.each([
    null,
    'ok',
    [],
    {},
    { ...ok, vaults: null },
    { ...ok, subscription: { mutedVaultIds: 'x' } },
    { ...ok, vaults: [{ id: 'v', wanted: 'yes', current: null }] },
  ])('形が違う応答は、trouble にする: %j', async (body) => {
    const api = reminderApi({
      get: () => Promise.resolve(body),
      put: () => Promise.reject(reminderError('unexpected_response')),
      delete: () => Promise.resolve(null),
    });
    await expect(api.load()).rejects.toMatchObject({ code: 'trouble' });
  });

  it.each([
    'null',
    '1',
    '[]',
    '{"accountId":"hanako","sent":null,"device":null}',
    '{"accountId":"hanako","sent":{},"device":{"endpoint":null,"muted":[1]}}',
    '{"accountId":"hanako","sent":{},"device":[]}',
  ])('壊れた中身は、ないものにする: %s', (text) => {
    const memory = reminderMemory({
      localStorage: { getItem: () => text } as unknown as Storage,
    });
    expect(memory.load()).toBeNull();
  });

  it('localStorage が使えなくても、例外を出さない', () => {
    const fail = () => {
      throw new DOMException('使えない', 'SecurityError');
    };
    const memory = reminderMemory({
      localStorage: { getItem: fail, setItem: fail, removeItem: fail } as unknown as Storage,
    });
    expect([memory.load(), memory.answered()]).toEqual([null, false]);
    expect(memory.save({ accountId: 'a', device: null, sent: {} })).toBe(false);
    expect(() => {
      memory.clear();
      memory.answer();
    }).not.toThrow();
  });

  it('送り済みの印が壊れていても、送り直せる', async () => {
    const device = new Device();
    device.values.set(
      'torisetsu-reminder',
      JSON.stringify({ accountId: 'hanako', device: null, sent: { [MINE]: null } }),
    );
    device.wanted.add(MINE);
    await device.open();
    expect(device.sent).toHaveLength(1);
  });
});

describe('identity とつないだ宛先', () => {
  const EMAIL = 'hanako@example.com';

  async function setUp() {
    const home = new FakeBrowser();
    const device = new Device();
    const identity: Identity = home.tab();
    const reminder = device.tab({
      remembered: () => identity.withRemembered((ids) => Promise.resolve(ids)),
    });
    const library = { subscribe: () => () => undefined } as unknown as Library;
    followReminder(identity, library, reminder, new SignalServer().tab());
    await identity.start();
    await identity.requestCode(EMAIL);
    await identity.verifyCode(CODE);
    const { view } = identity.state();
    if (view.screen !== 'recovery-key') throw new Error(view.screen);
    await identity.recoveryKeySaved();
    await identity.register(view.text.slice(-4), true);
    const settle = async () => {
      await home.idle();
      await device.idle();
    };
    await settle();
    await reminder.turnOn();
    await settle();
    expect(device.row).not.toBeNull();
    return { home, device, identity, reminder, settle };
  }

  it.each([false, true])('ログアウトすると消える (オフライン: %s)', async (offline) => {
    const { home, device, identity, settle } = await setUp();
    home.server.offline = offline;
    if (offline) device.refusals.load = device.refusals.remove = 'unreachable';
    await identity.signOut();
    await settle();
    nothingKept(device);
  });

  it('端末を外されたら消える', async () => {
    const { home, device, identity, settle } = await setUp();
    home.server.removeDevices();
    await identity.wake();
    await settle();
    nothingKept(device);
  });

  it('入れ直している途中でログアウトしても残らない', async () => {
    const { device, identity, reminder, settle } = await setUp();
    device.row = null;
    const gate = device.hold('put');
    const refreshing = reminder.refresh();
    await gate.reached;
    await identity.signOut();
    gate.release();
    await refreshing;
    await settle();
    nothingKept(device);
  });
});
