import { readSignalSchedule, type SignalSchedule } from '@torisetsu/domain/reminder';
import {
  type PushView,
  ReminderError,
  type ReminderErrorCode,
  type Rounds,
  type SentReminder,
  type ServerSignals,
  type Signal,
  type SignalsPorts,
} from './ports.ts';
import { isFinished, signalKey } from './progress.ts';
import type { ReminderAccount } from './reminder.ts';

/** 「やった」を送れなかったときに、次に送り直すまでの間隔。続くほど長くする */
const RETRY_DELAYS = [15_000, 60_000, 5 * 60_000, 15 * 60_000] as const;
/** 1 日の上限に達したときの間隔。日付が変わったかを見るだけ */
const DAILY_LIMIT_DELAY = 60 * 60_000;

/**
 * サーバーの合図が、記録と違う
 * - `stopped`: 合図がない。知らせていない
 * - `outdated`: 前の決まりのまま知らせている
 */
export type SignalDrift = 'stopped' | 'outdated';

export interface SignalsState {
  /** リマインダーを使える。つながっていなければ、最後に聞いた答え */
  readonly enabled: boolean;
  /** どの回まで済んだか。まだ送っていない「やった」も入る */
  readonly done: Rounds;
  /** まだ送っていない「やった」 */
  readonly unsent: Rounds;
  /** 「やった」を断られたもの */
  readonly refused: ReadonlySet<string>;
  readonly drifts: ReadonlyMap<string, SignalDrift>;
}

const CLOSED: SignalsState = {
  enabled: false,
  done: {},
  unsent: {},
  refused: new Set(),
  drifts: new Map(),
};

type ViewChange = (view: PushView) => PushView;

/** 開いているアカウント。閉じたら、待っていた処理の結果は使わない */
interface Opened {
  readonly account: ReminderAccount;
  view: PushView;
  /** 端末に書いている途中のもの。読み直したものに、当て直す */
  readonly writing: Set<ViewChange>;
  /** 端末に書けなかったもの。次に書くときに、一緒に書く */
  unsaved: readonly ViewChange[];
  /** 端末から読み終えた */
  readonly ready: Promise<void>;
  /** サーバーの合図。まだ聞けていなければ null */
  signals: Map<string, Map<string, Signal>> | null;
  /** 聞いている間に書けた合図。古い答えで戻さない */
  written: { readonly vaultId: string; readonly id: string; readonly signal: Signal | null }[];
  /** 違いを確かめるために、もう聞き直した記録と版 */
  readonly rechecked: Set<string>;
  /** 聞き直せなかった。次に聞けるまで、繰り返さない */
  holdsRecheck: boolean;
  /** 使えるかどうかを、1 度は聞けた */
  heard: boolean;
  /** 1 日の上限に達した日 (UTC) */
  fullOn: string | null;
  /** 送れなかった。時間がたつか、人が押すか、聞き直せるまで送らない */
  holdsSend: boolean;
  failures: number;
  cancelRetry: () => void;
}

export type Signals = ReturnType<typeof createSignals>;

/** リマインダーの、端末の側。サーバーの合図を聞き、「やった」を送る。文は扱わない */
export function createSignals(ports: SignalsPorts) {
  const { api, store, now } = ports;
  const listeners = new Set<() => void>();
  let state = CLOSED;
  let opened: Opened | null = null;
  let refreshing: Promise<void> | null = null;

  const update = (change: Partial<SignalsState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const blank = (accountId: string): PushView => ({
    ...{ accountId, enabled: false, done: {}, unsent: {} },
  });

  function show(mine: Opened): void {
    if (mine !== opened) return;
    const { enabled, done, unsent } = mine.view;
    update({ enabled, done: latest(done, unsent), unsent });
  }

  /** 画面にすぐ出し、端末にも書く。端末に置けなければ、開いている間だけ覚える */
  async function change(mine: Opened, next: ViewChange): Promise<void> {
    mine.view = next(mine.view);
    show(mine);
    if (!mine.account.remembered) return;
    const { accountId } = mine.account;
    mine.writing.add(next);
    const late = mine.unsaved;
    try {
      const stored = await store.update(accountId, (found) =>
        [...late, next].reduce((view, each) => each(view), found ?? blank(accountId)),
      );
      mine.writing.delete(next);
      mine.unsaved = mine.unsaved.filter((each) => !late.includes(each));
      if (stored) adopt(mine, stored);
    } catch {
      mine.writing.delete(next);
      mine.unsaved = [...mine.unsaved, next];
    }
  }

  /** ほかのタブが書いたものを取り込む */
  function adopt(mine: Opened, stored: PushView): void {
    mine.view = [...mine.unsaved, ...mine.writing].reduce((view, next) => next(view), stored);
    show(mine);
  }

  async function reload(mine: Opened): Promise<void> {
    if (!mine.account.remembered) return;
    const stored = await store.load(mine.account.accountId).catch(() => null);
    if (stored) adopt(mine, stored);
  }

  function open(account: ReminderAccount): void {
    const before = opened?.account;
    if (before?.accountId === account.accountId && before.remembered === account.remembered) return;
    close();
    const mine: Opened = {
      account,
      view: blank(account.accountId),
      writing: new Set(),
      unsaved: [],
      ready: Promise.resolve().then(() => reload(mine)),
      signals: null,
      written: [],
      rechecked: new Set(),
      ...{ holdsRecheck: false, heard: false },
      fullOn: null,
      holdsSend: false,
      failures: 0,
      cancelRetry: () => undefined,
    };
    opened = mine;
  }

  function close(): void {
    if (!opened) return;
    opened.cancelRetry();
    opened = null;
    refreshing = null;
    update(CLOSED);
  }

  /** サーバーの合図を聞く。開いたとき・つながり直したとき・画面に戻ったときに呼ぶ */
  function refresh(): Promise<void> {
    const mine = opened;
    return load().then(
      () => {
        if (!mine || mine !== opened) return;
        mine.holdsSend = false;
        void send();
      },
      () => undefined,
    );
  }

  /** @returns 聞けなければ ReminderError */
  function load(): Promise<void> {
    const mine = opened;
    if (!mine) return Promise.resolve();
    if (refreshing) return refreshing;
    mine.written = [];
    const next = (async () => {
      await mine.ready;
      try {
        const found = await api.load();
        if (mine !== opened) return;
        // 応答を待つ間に、別の人に替わっていた
        if (found.enabled && found.accountId !== mine.account.accountId) {
          throw new ReminderError('trouble');
        }
        settle(mine, found);
      } catch (error) {
        const code = failed(error);
        // 機能が切か、1 つ前の Worker
        if (mine === opened && code === 'closed') turnedOff(mine);
        else throw error;
      }
    })().finally(() => {
      if (refreshing === next) refreshing = null;
    });
    refreshing = next;
    void next.then(
      () => {
        if (mine !== opened) return;
        mine.holdsRecheck = false;
        compare(mine);
        void send();
      },
      () => {
        mine.holdsRecheck = true;
      },
    );
    return next;
  }

  function settle(mine: Opened, { enabled, vaults }: ServerSignals): void {
    mine.heard = true;
    if (!enabled) {
      turnedOff(mine);
      return;
    }
    const signals = new Map(
      vaults.map(({ id, signals: found }) => [
        id,
        new Map(found.map(({ id: recordId, ...signal }) => [recordId, signal])),
      ]),
    );
    mine.signals = signals;
    for (const { vaultId, id, signal } of mine.written) {
      // どこまで済んだかは、いま聞いた答えのほうが新しいことがある
      const heard = signals.get(vaultId)?.get(id)?.doneThrough ?? null;
      const doneThrough = Math.max(heard ?? 0, signal?.doneThrough ?? 0) || null;
      put(signals, vaultId, id, signal && { ...signal, doneThrough });
    }
    const done: Record<string, number> = {};
    for (const [vaultId, found] of signals) {
      for (const [id, { doneThrough }] of found) {
        if (doneThrough !== null) done[signalKey(vaultId, id)] = doneThrough;
      }
    }
    const isOpenable = (key: string) => signals.has(key.split(' ')[0] ?? '');
    const isListed = (key: string) => {
      const [vaultId = '', id = ''] = key.split(' ');
      return signals.get(vaultId)?.has(id) ?? false;
    };
    const next: ViewChange = (view) => ({
      ...view,
      enabled,
      // 聞いている間に押したものを、古い答えで戻さない。もう合図のないものは捨てる
      done: latest(done, only(view.done, isListed)),
      // もう開けない保管庫の分は、送る先がない
      unsent: only(view.unsent, isOpenable),
    });
    // 開くたびに、同じものを端末に書かない
    if (JSON.stringify(next(mine.view)) !== JSON.stringify(mine.view)) void change(mine, next);
  }

  function turnedOff(mine: Opened): void {
    mine.heard = true;
    mine.signals = null;
    if (state.drifts.size > 0) update({ drifts: new Map() });
    if (mine.view.enabled) void change(mine, (view) => ({ ...view, enabled: false }));
  }

  /**
   * 記録と合図を比べる。違いを見つけたら 1 度だけ聞き直し、それでも違うものだけを出す。
   * ほかの端末が直した直後は、どちらかが先に届くため
   */
  function compare(mine: Opened): void {
    const reminders = ports.reminders();
    if (!reminders || refreshing) return;
    const drifts = new Map<string, SignalDrift>();
    let asks = false;
    for (const reminder of mine.signals ? reminders : []) {
      const drift = driftOf(mine, reminder);
      if (!drift) continue;
      const key = signalKey(reminder.vaultId, reminder.id);
      const mark = `${key} ${String(reminder.version)}`;
      if (mine.rechecked.has(mark)) drifts.set(key, drift);
      else if (!mine.holdsRecheck) {
        mine.rechecked.add(mark);
        asks = true;
      }
    }
    const isSame =
      drifts.size === state.drifts.size &&
      [...drifts].every(([key, drift]) => state.drifts.get(key) === drift);
    if (!isSame && !asks) update({ drifts });
    if (asks) {
      void load().catch(() => {
        mine.rechecked.clear();
      });
    }
  }

  function driftOf(mine: Opened, { vaultId, id, schedule }: SentReminder): SignalDrift | null {
    const vault = mine.signals?.get(vaultId);
    const wanted = schedule && readSignalSchedule(schedule);
    // この版が知らない決まりは、比べられない
    if (!vault || !wanted) return null;
    if (isFinished(wanted, state.done[signalKey(vaultId, id)] ?? null, now())) return null;
    const signal = vault.get(id);
    if (!signal) return 'stopped';
    const found = signal.schedule && readSignalSchedule(signal.schedule);
    return found && isSameSchedule(found, wanted) ? null : 'outdated';
  }

  /** 記録を受け取ったか、送り終えたか、変えたとき */
  function follow(): void {
    const mine = opened;
    if (!mine?.signals) return;
    compare(mine);
    if (Object.keys(mine.view.unsent).length > 0) void send();
  }

  /**
   * 「やった」。画面ではすぐに済みにして、つながったら送る
   * @param through どの回までか
   */
  async function done(vaultId: string, recordId: string, through: number): Promise<void> {
    const mine = opened;
    if (!mine) return;
    const key = signalKey(vaultId, recordId);
    forgive(key);
    await change(mine, (view) => ({ ...view, unsent: latest(view.unsent, { [key]: through }) }));
    mine.failures = 0;
    mine.holdsSend = false;
    await send();
  }

  /** 断られた知らせを閉じる */
  function forgive(key: string): void {
    if (!state.refused.has(key)) return;
    update({ refused: new Set([...state.refused].filter((each) => each !== key)) });
  }

  let sending: Promise<void> | null = null;
  let sendAgain = false;

  /** 送れる「やった」を送る。2 つのタブで開いていても、1 回だけ送る */
  function send(): Promise<void> {
    if (sending) {
      sendAgain = true;
      return sending;
    }
    sending = (async () => {
      // `sending` に入れ終わってから始める
      await Promise.resolve();
      do {
        sendAgain = false;
        const mine = opened;
        if (!mine || !isSendable(mine)) continue;
        mine.cancelRetry();
        await ports.exclusive(() => sendAll(mine)).catch(() => undefined);
      } while (sendAgain as boolean);
      // 頼まれたことを落とさないように、見終わったらすぐに空ける
      sending = null;
    })();
    return sending;
  }

  function isSendable(mine: Opened): boolean {
    return (
      mine.view.enabled &&
      !mine.holdsSend &&
      mine.fullOn !== today() &&
      Object.keys(mine.view.unsent).some((key) => stateOf(key) !== 'waiting')
    );
  }

  const stateOf = (key: string) => {
    const [vaultId = '', id = ''] = key.split(' ');
    return ports.recordState(vaultId, id);
  };

  async function sendAll(mine: Opened): Promise<void> {
    // 順番を待つ間に、ほかのタブが送っているかもしれない
    await reload(mine);
    for (const [key, through] of Object.entries(mine.view.unsent)) {
      if (mine !== opened) return;
      const found = stateOf(key);
      if (found === 'waiting') continue;
      const [vaultId = '', id = ''] = key.split(' ');
      if (found === 'gone') {
        await change(mine, (view) => withoutUnsent(view, key, through));
        continue;
      }
      try {
        await api.complete(vaultId, id, through);
      } catch (error) {
        const code = failed(error);
        if (mine !== opened) return;
        if (code === 'read-only' || code === 'closed' || code === 'rejected') {
          // 相手から外れたか、合図がなくなっていた。送り直しても変わらないので、画面に戻す
          await change(mine, (view) => withoutUnsent(view, key, through));
          if (mine === opened) update({ refused: new Set([...state.refused, key]) });
          continue;
        }
        if (code === 'signals-off') turnedOff(mine);
        else retryLater(mine, code);
        return;
      }
      mine.failures = 0;
      await change(mine, (view) => ({
        ...withoutUnsent(view, key, through),
        done: latest(view.done, { [key]: through }),
      }));
    }
  }

  function retryLater(mine: Opened, code: ReminderErrorCode): void {
    mine.holdsSend = true;
    // ログインし直したら、また開いて送る
    if (code === 'unauthenticated') return;
    if (code === 'daily-limit') mine.fullOn = today();
    const delay =
      code === 'daily-limit'
        ? DAILY_LIMIT_DELAY
        : (RETRY_DELAYS[mine.failures] ?? RETRY_DELAYS[RETRY_DELAYS.length - 1] ?? 0);
    mine.failures += 1;
    const again = () => {
      if (mine !== opened) return;
      if (mine.fullOn === today()) {
        mine.cancelRetry = ports.later(DAILY_LIMIT_DELAY, again);
        return;
      }
      mine.holdsSend = false;
      void send();
    };
    mine.cancelRetry = ports.later(delay, again);
  }

  function failed(error: unknown): ReminderErrorCode {
    const code = error instanceof ReminderError ? error.code : 'trouble';
    if (code === 'unauthenticated') ports.sessionLost();
    return code;
  }

  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: (): SignalsState => state,
    open,
    close,
    refresh,
    follow,
    done,
    forgive,

    /** サーバーが合図を受け取れるか。まだ聞けていなければ、聞き終わるまで待つ。分からなければ ReminderError */
    accepts: async (): Promise<boolean> => {
      const mine = opened;
      if (mine && !mine.heard) await load();
      if (!mine || mine !== opened) throw new ReminderError('trouble');
      return mine.signals !== null;
    },

    /** 記録と一緒に、合図も書けた。聞き直さずに、手元の合図も同じものにする */
    written: (vaultId: string, id: string, schedule: SignalSchedule | null): void => {
      const mine = opened;
      if (!mine) return;
      const before = mine.signals?.get(vaultId)?.get(id);
      const signal = schedule && { schedule, doneThrough: before?.doneThrough ?? null };
      if (refreshing) mine.written.push({ vaultId, id, signal });
      if (mine.signals) put(mine.signals, vaultId, id, signal);
    },

    /** 合図の付いた書き込みを、機能が切だと断られた */
    unavailable: (): void => {
      if (opened) turnedOff(opened);
    },

    /**
     * 送れる「やった」を送り終わるまで待つ
     * @returns すべて送れたら true
     */
    async flush(): Promise<boolean> {
      const mine = opened;
      if (!mine) return false;
      // 人が「送ってからログアウト」を押した
      mine.holdsSend = false;
      await send();
      return mine === opened && Object.keys(mine.view.unsent).length === 0;
    },
  };
}

function put(
  signals: Map<string, Map<string, Signal>>,
  vaultId: string,
  id: string,
  signal: Signal | null,
): void {
  if (signal) signals.get(vaultId)?.set(id, signal);
  else signals.get(vaultId)?.delete(id);
}

/** 同じものなら、後の回のほうを残す */
function latest(a: Rounds, b: Rounds): Rounds {
  const merged: Record<string, number> = { ...a };
  for (const [key, round] of Object.entries(b)) merged[key] = Math.max(merged[key] ?? 0, round);
  return merged;
}

const only = (rounds: Rounds, keeps: (key: string) => boolean): Rounds =>
  Object.fromEntries(Object.entries(rounds).filter(([key]) => keeps(key)));

/** 送っている間に、もっと後の回まで押していたら、そちらは残す */
const withoutUnsent = (view: PushView, key: string, through: number): PushView => ({
  ...view,
  unsent: Object.fromEntries(
    Object.entries(view.unsent).filter(([each, round]) => each !== key || round > through),
  ),
});

/** どちらも `readSignalSchedule` でそろえてあり、並びも同じになる */
const isSameSchedule = (a: SignalSchedule, b: SignalSchedule): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
