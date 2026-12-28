// リマインダーの「やった」と合図を、壊しにいく側から確かめる。中身は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import { signalKey } from '../src/contexts/reminder/index.ts';
import { DAY, daily, HANAKO, HOUR, NOW, signalOf, SignalServer } from './support/signals.ts';

const KEY = signalKey('home', 'water');
const TRASH = signalKey('home', 'trash');
const MORNING = NOW - HOUR;
const TARO = { accountId: 'taro', remembered: true };

let server: SignalServer;

beforeEach(() => {
  server = new SignalServer();
  server.add('water', daily);
});

/** 聞いた答えを、手で放すまで止める */
function hold(): () => void {
  let release = () => {};
  server.gate = new Promise((resolve) => (release = resolve));
  return release;
}

describe('2 つのタブ', () => {
  it('同じ回を同時に押しても、1 回だけ送る', async () => {
    const [first, second] = [await server.open(), await server.open()];
    await Promise.all([
      first.done('home', 'water', MORNING),
      second.done('home', 'water', MORNING),
    ]);
    await server.idle();
    expect(server.completed).toEqual([['water', MORNING]]);
    expect(server.view?.unsent).toEqual({});
  });

  it('片方が後の回を押していたら、前の回を送り終わっても消えない', async () => {
    const [first, second] = [await server.open(), await server.open()];
    server.refusal = 'unreachable';
    await first.done('home', 'water', MORNING - DAY);
    await second.done('home', 'water', MORNING);
    expect(server.view?.unsent).toEqual({ [KEY]: MORNING });
    server.refusal = null;
    await server.retry();
    // 後の回が済めば、前の回も済む。前の回だけが送られて終わりにはならない
    expect(server.completed.at(-1)).toEqual(['water', MORNING]);
    expect(server.view).toMatchObject({ unsent: {}, done: { [KEY]: MORNING } });
  });

  it('後の回を押した後に、古い画面で前の回を押しても、戻らない', async () => {
    const [first, second] = [await server.open(), await server.open()];
    server.refusal = 'unreachable';
    await first.done('home', 'water', MORNING);
    await second.done('home', 'water', MORNING - DAY);
    expect(server.view?.unsent).toEqual({ [KEY]: MORNING });
  });

  it('送っている間に後の回を押したら、それも送る', async () => {
    const signals = await server.open();
    let release = () => {};
    server.sending = new Promise((resolve) => (release = resolve));
    const first = signals.done('home', 'water', MORNING - DAY);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(server.calls).toBe(1);
    const second = signals.done('home', 'water', MORNING);
    release();
    await Promise.all([first, second]);
    await server.idle();
    expect(server.completed.map(([, through]) => through)).toEqual([MORNING - DAY, MORNING]);
    expect(server.view?.unsent).toEqual({});
  });
});

describe('ログアウトと、人が替わるとき', () => {
  it('聞いている間に人が替わったら、前の人の答えを使わない', async () => {
    server.add('water', daily, signalOf(daily, MORNING));
    const release = hold();
    const signals = server.tab();
    signals.open(HANAKO);
    const asked = signals.refresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
    signals.close();
    server.remembered = ['taro'];
    server.accountId = 'taro';
    signals.open(TARO);
    release();
    await asked;
    await server.idle();
    expect(signals.state()).toMatchObject({ done: {}, unsent: {} });
    expect(server.view?.accountId).not.toBe('hanako');
  });

  it('鍵を消した後に届いた失敗で、前の人の行を書き直さない', async () => {
    const signals = await server.open();
    server.refusal = 'unreachable';
    await signals.done('home', 'water', MORNING);
    // ログアウト。端末の行も消える
    signals.close();
    server.remembered = [];
    server.view = null;
    server.refusal = null;
    await server.retry();
    await signals.done('home', 'water', MORNING);
    expect(server.view).toBeNull();
    expect(server.completed).toEqual([]);
  });

  it('送ってからログアウトは、送れなければ false', async () => {
    const signals = await server.open();
    server.refusal = 'trouble';
    await signals.done('home', 'water', MORNING);
    expect(await signals.flush()).toBe(false);
    server.refusal = null;
    expect(await signals.flush()).toBe(true);
    expect(server.completed).toEqual([['water', MORNING]]);
  });
});

describe('途中で変わる', () => {
  it('1 つが断られても、ほかは送る', async () => {
    server.add('trash', daily);
    server.states = { water: 'waiting', trash: 'waiting' };
    const signals = await server.open();
    await signals.done('home', 'water', MORNING);
    await signals.done('home', 'trash', MORNING);
    // 「ごみ」の相手から外れた
    server.signals.delete('water');
    server.states = {};
    signals.follow();
    await server.idle();
    expect(server.completed).toEqual([['trash', MORNING]]);
    expect(signals.state().refused).toEqual(new Set([KEY]));
    expect(signals.state().done).toEqual({ [TRASH]: MORNING });
  });

  it('途中で権限が下がって断られたら、捨てて伝える', async () => {
    const signals = await server.open();
    server.refusal = 'read-only';
    await signals.done('home', 'water', MORNING);
    expect(signals.state()).toMatchObject({ done: {}, unsent: {}, refused: new Set([KEY]) });
    expect(server.timers).toEqual([]);
  });

  it('途中で機能が切になっても「やった」は残し、入になったら 1 回だけ送る', async () => {
    const signals = await server.open();
    server.refusal = 'signals-off';
    await signals.done('home', 'water', MORNING);
    expect(signals.state()).toMatchObject({ enabled: false, unsent: { [KEY]: MORNING } });
    expect(signals.state().refused.size).toBe(0);
    server.enabled = false;
    await signals.refresh();
    await server.retry();
    signals.follow();
    await server.idle();
    expect(server.calls).toBe(1);

    server.enabled = true;
    server.refusal = null;
    await signals.refresh();
    await server.idle();
    expect(server.completed).toEqual([['water', MORNING]]);
    expect(signals.state().unsent).toEqual({});
  });

  it('ログインが切れたら、2 件目は送らずに残す', async () => {
    server.add('trash', daily);
    server.states = { water: 'waiting', trash: 'waiting' };
    const signals = await server.open();
    await signals.done('home', 'water', MORNING);
    await signals.done('home', 'trash', MORNING);
    server.refusal = 'unauthenticated';
    server.states = {};
    signals.follow();
    await server.idle();
    expect(server.calls).toBe(1);
    // 時間をおいても変わらないので、送り直しは仕掛けない
    expect(server.timers).toEqual([]);
    expect(Object.keys(server.view?.unsent ?? {})).toHaveLength(2);
  });
});

describe('合図の違い', () => {
  it('文を出すかと、相手の並び順だけの違いは、違いにしない', async () => {
    const two = { ...daily, to: ['taro', 'hanako'] };
    server.add('water', { ...two, hidesText: true }, signalOf({ ...two, to: ['hanako', 'taro'] }));
    const signals = await server.open();
    expect(signals.state().drifts.size).toBe(0);
    expect(server.loads).toBe(1);
  });

  it.each([
    ['知らない繰り返し', { ...daily, repeat: 'yearly' }],
    ['ありえない時刻', { ...daily, time: '25:00' }],
    ['相手がいない', { ...daily, to: [] }],
  ])('%sの記録は、違うと言わない', async (_name, schedule) => {
    server.add('water', schedule, null);
    const signals = await server.open();
    expect(signals.state().drifts.size).toBe(0);
    expect(server.loads).toBe(1);
  });

  it('サーバーだけが知らない決まりを持っていたら、前の時刻と伝える', async () => {
    server.add('water', daily, { schedule: null, doneThrough: null });
    const signals = await server.open();
    expect(signals.state().drifts).toEqual(new Map([[KEY, 'outdated']]));
  });
});
