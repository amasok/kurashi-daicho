// リマインダーの「やった」と、ずれた合図を見つけること。中身は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import { signalKey } from '../src/contexts/reminder/index.ts';
import type { ReminderErrorCode } from '../src/contexts/reminder/application/ports.ts';
import { DAY, daily, HANAKO, HOUR, NOW, signalOf, SignalServer } from './support/signals.ts';

const KEY = signalKey('home', 'water');
/** けさの回 */
const MORNING = NOW - HOUR;

let server: SignalServer;

beforeEach(() => {
  server = new SignalServer();
  server.add('water', daily);
});

describe('やった', () => {
  it('つながらない間に押すと画面では済みになり、つながると 1 回だけ送り、次の回は消さない', async () => {
    const signals = await server.open();
    server.refusal = 'unreachable';
    await signals.done('home', 'water', MORNING);
    expect(signals.state()).toMatchObject({ done: { [KEY]: MORNING }, unsent: { [KEY]: MORNING } });
    expect(server.view?.unsent).toEqual({ [KEY]: MORNING });

    // 2 日後に、2 つのタブで開き直す
    server.time += 2 * DAY;
    server.refusal = null;
    const [first, second] = [server.tab(), server.tab()];
    for (const tab of [first, second]) tab.open(HANAKO);
    await Promise.all([first.refresh(), second.refresh()]);
    await server.idle();
    expect(server.completed).toEqual([['water', MORNING]]);
    expect(server.view).toMatchObject({ unsent: {}, done: { [KEY]: MORNING } });
    expect(first.state().unsent).toEqual({});
  });

  it('前に使った人の分は、使わず、送らない', async () => {
    const signals = await server.open();
    server.refusal = 'unreachable';
    await signals.done('home', 'water', MORNING);
    signals.close();
    expect(signals.state().done).toEqual({});

    server.refusal = null;
    server.remembered = ['taro'];
    server.accountId = 'taro';
    const taro = await server.open({ accountId: 'taro', remembered: true });
    expect(taro.state()).toMatchObject({ done: {}, unsent: {} });
    expect(server.completed).toEqual([]);
    expect(server.view?.accountId).toBe('taro');
  });

  it.each<ReminderErrorCode>(['unreachable', 'too-many-requests', 'trouble'])(
    '%s なら残し、間を空けて送り直す',
    async (code) => {
      const signals = await server.open();
      server.refusal = code;
      await signals.done('home', 'water', MORNING);
      expect(server.timers).toHaveLength(1);
      server.refusal = null;
      await server.retry();
      expect(server.completed).toEqual([['water', MORNING]]);
      expect(signals.state().unsent).toEqual({});
    },
  );

  it.each<ReminderErrorCode>(['too-many-requests', 'trouble', 'unauthenticated'])(
    '%s の間は、記録の様子が変わっても送らず、押し直せば送る',
    async (code) => {
      const signals = await server.open();
      server.refusal = code;
      await signals.done('home', 'water', MORNING);
      for (let count = 0; count < 5; count += 1) {
        signals.follow();
        await server.idle();
      }
      expect(server.calls).toBe(1);
      server.refusal = null;
      await signals.done('home', 'water', MORNING);
      expect(server.completed).toEqual([['water', MORNING]]);
    },
  );

  it('端末に書けなくても送り、書けるようになっても、済んだものを送り直さない', async () => {
    const signals = await server.open();
    server.full = true;
    server.refusal = 'unreachable';
    await signals.done('home', 'water', MORNING);
    expect(signals.state().unsent).toEqual({ [KEY]: MORNING });
    server.refusal = null;
    await server.retry();
    expect(server.completed).toEqual([['water', MORNING]]);
    expect(signals.state()).toMatchObject({ unsent: {}, done: { [KEY]: MORNING } });

    server.full = false;
    await signals.done('home', 'water', MORNING + DAY);
    await signals.refresh();
    await server.idle();
    expect(server.calls).toBe(3);
    expect(server.view).toMatchObject({ unsent: {}, done: { [KEY]: MORNING + DAY } });
  });

  it('聞いている間に記録を書いても、ほかの人の「やった」を戻さない', async () => {
    const signals = await server.open();
    server.signals.set('water', signalOf(daily, MORNING));
    let release = () => {};
    server.gate = new Promise((resolve) => (release = resolve));
    const asked = signals.refresh();
    await Promise.resolve();
    signals.written('home', 'water', signalOf(daily).schedule);
    release();
    await asked;
    expect(signals.state().done).toEqual({ [KEY]: MORNING });
  });

  it('1 日の上限なら、次の日まで送らない', async () => {
    const signals = await server.open();
    server.refusal = 'daily-limit';
    await signals.done('home', 'water', MORNING);
    server.refusal = null;
    await server.retry();
    signals.follow();
    await server.idle();
    expect(server.calls).toBe(1);
    expect(signals.state().done).toEqual({ [KEY]: MORNING });
    server.time += DAY;
    await server.retry();
    expect(server.completed).toEqual([['water', MORNING]]);
  });

  it('ログインが切れていたら残し、ログインの後に送る', async () => {
    const signals = await server.open();
    server.refusal = 'unauthenticated';
    await signals.done('home', 'water', MORNING);
    expect(server.sessionsLost).toBe(1);
    expect(server.timers).toEqual([]);
    server.refusal = null;
    await signals.refresh();
    await server.idle();
    expect(server.completed).toEqual([['water', MORNING]]);
  });

  it.each<ReminderErrorCode>(['read-only', 'closed', 'rejected'])(
    '%s なら捨てて画面に戻し、断られたことを残す',
    async (code) => {
      const signals = await server.open();
      server.refusal = code;
      await signals.done('home', 'water', MORNING);
      expect(signals.state()).toMatchObject({ done: {}, unsent: {}, refused: new Set([KEY]) });
      expect(server.view?.unsent).toEqual({});
      signals.forgive(KEY);
      expect(signals.state().refused.size).toBe(0);
    },
  );

  it('記録を送り終わるまで待ち、記録がもうなければ捨てる', async () => {
    server.states = { water: 'waiting' };
    const signals = await server.open();
    await signals.done('home', 'water', MORNING);
    expect(server.calls).toBe(0);
    server.states = { water: 'sent' };
    signals.follow();
    await server.idle();
    expect(server.completed).toEqual([['water', MORNING]]);

    server.states = { water: 'gone' };
    await signals.done('home', 'water', MORNING + DAY);
    expect(server.calls).toBe(1);
    expect(signals.state()).toMatchObject({ unsent: {}, refused: new Set() });
  });

  it('聞いている間に押しても、古い答えで戻らない', async () => {
    const signals = await server.open();
    let release = () => {};
    server.gate = new Promise((resolve) => (release = resolve));
    const asked = signals.refresh();
    await signals.done('home', 'water', MORNING);
    release();
    await asked;
    expect(signals.state().done).toEqual({ [KEY]: MORNING });
  });

  it('端末を覚えていなければ、端末に書かずに送る', async () => {
    const signals = await server.open({ ...HANAKO, remembered: false });
    await signals.done('home', 'water', MORNING);
    expect(server.completed).toHaveLength(1);
    expect(server.view).toBeNull();
  });

  it('つながらないまま開いても、前に使えたなら使える', async () => {
    (await server.open()).close();
    server.loadRefusal = 'unreachable';
    const signals = await server.open();
    expect(signals.state().enabled).toBe(true);
    await expect(signals.accepts()).rejects.toMatchObject({ code: 'unreachable' });
  });

  it('聞き終わる前に閉じたら、使えないとは答えず、分からないとする', async () => {
    const signals = server.tab();
    signals.open(HANAKO);
    const asked = signals.accepts();
    signals.close();
    await expect(asked).rejects.toMatchObject({ code: 'trouble' });
    await expect(signals.accepts()).rejects.toMatchObject({ code: 'trouble' });
  });
});

describe('機能が切', () => {
  it.each(['切', '1 つ前の Worker'])('%s なら、使えない', async (kind) => {
    if (kind === '切') server.enabled = false;
    else server.loadRefusal = 'closed';
    const signals = await server.open();
    expect(signals.state()).toMatchObject({ enabled: false, drifts: new Map() });
    expect(await signals.accepts()).toBe(false);
    expect(server.loads).toBe(1);
  });
});

describe('ずれた合図', () => {
  const other = { ...daily, time: '20:00' };

  it('合図がないものと違うものを、聞き直しても違うときだけ出し、直すと消える', async () => {
    server.add('water', daily, null);
    server.add('trash', daily, signalOf(other));
    const signals = await server.open();
    expect(server.loads).toBe(2);
    expect(signals.state().drifts).toEqual(
      new Map([
        [KEY, 'stopped'],
        [signalKey('home', 'trash'), 'outdated'],
      ]),
    );
    const schedule = signalOf(daily).schedule;
    signals.written('home', 'water', schedule);
    signals.written('home', 'trash', schedule);
    signals.follow();
    expect(signals.state().drifts.size).toBe(0);
    expect(server.loads).toBe(2);
  });

  it('ほかの端末が直した直後は、聞き直して合えば出さない', async () => {
    const signals = await server.open();
    const seen: number[] = [];
    signals.subscribe(() => seen.push(signals.state().drifts.size));
    server.add('water', other, signalOf(other), 2);
    signals.follow();
    await server.idle();
    expect(server.loads).toBe(2);
    expect(Math.max(0, ...seen)).toBe(0);
  });

  it('足した直後と、受け取っている途中には出さない', async () => {
    const signals = await server.open();
    server.reminders = null;
    signals.follow();
    signals.written('home', 'new', signalOf(daily).schedule);
    server.add('new', daily, null);
    signals.follow();
    await server.idle();
    expect(signals.state().drifts.size).toBe(0);
    expect(server.loads).toBe(1);
  });

  it('済んだ 1 回だけのものと、30 日たったものには出さない', async () => {
    const once = { repeat: 'once', time: '08:00', again: 1, to: 'all' } as const;
    const long = { ...once, date: '2026-11-20', from: NOW - 60 * DAY } as never;
    server.add('water', long, null);
    const signals = await server.open();
    expect(signals.state().drifts.size).toBe(0);
  });

  it('聞き直せない間は、違うとは言わず、何度も聞かない', async () => {
    const signals = await server.open();
    server.loadRefusal = 'unreachable';
    server.add('water', other, signalOf(daily), 2);
    for (let count = 0; count < 3; count += 1) {
      signals.follow();
      await server.idle();
    }
    expect(signals.state().drifts.size).toBe(0);
    expect(server.loads).toBe(2);
  });
});
