import { type Bytes, parseRecoveryKey } from '@torisetsu/crypto';
import { openWithPasskey } from './account-key.ts';
import {
  type Authenticator,
  type PasskeyKeyWraps,
  StorageError,
  type StorageErrorCode,
} from './ports.ts';
import { openAccountKey } from './recovery.ts';
import { type IdentityState, KeyMismatch, type Problem, problemOf, type View } from './state.ts';

/** ほかのアプリから戻ったとき、離れてからこの長さ (ミリ秒) を過ぎていたら求める */
export const LOCK_DELAYS = [0, 60_000, 300_000] as const;
export type LockDelay = (typeof LOCK_DELAYS)[number];
const FIRST_DELAY: LockDelay = 60_000;

/** 写真を撮る間など、アプリの操作の続きで離れたときに待つ長さ。選んだ長さのほうが長ければ、そちら */
const ERRAND = 5 * 60_000;

/** オフラインでも照らせるように、端末に置く包み。サーバーにあるものと同じ */
export interface AppLockKeys extends PasskeyKeyWraps {
  readonly accountId: string;
  readonly recovery: { readonly version: number; readonly wrap: Bytes };
}

export interface AppLock extends AppLockKeys {
  readonly delay: LockDelay;
}

/** 失敗はすべて StorageError */
export interface AppLockStore {
  /** @returns 選んでいないか、守るもの (そのアカウントの鍵) がこの端末になければ null */
  load(): Promise<AppLock | null>;
  /** @returns そのアカウントの鍵がこの端末になければ、置かずに false */
  save(lock: AppLock): Promise<boolean>;
  /** @returns 置いたもの。もう置いていなければ、`change` を呼ばずに null */
  update(accountId: string, change: (lock: AppLock) => AppLock | null): Promise<AppLock | null>;
}

/** 開いたまま離れた時刻。どのアカウントの設定で開いていたかも残す */
export interface LeftOpen {
  readonly accountId: string;
  readonly at: number;
}

/** そのタブだけの控え。読み直しても残り、タブを閉じると消える。読み書きできなくても投げない */
export interface LeftOpenNote {
  /** 読んだら消す */
  take(): LeftOpen | null;
  keep(left: LeftOpen | null): void;
}

export interface AppLockPorts {
  readonly store: AppLockStore;
  readonly authenticator: Authenticator;
  /** 開いているアカウントの包みを、サーバーに聞く */
  readonly keys: () => Promise<AppLockKeys>;
  /** 同じ端末のほかのタブに、設定が変わったことだけを伝える */
  readonly tabs: { announce(): void; listen(listener: () => void): void };
  readonly leftOpen: LeftOpenNote;
  readonly now: () => number;
  /** 時計を直しても戻らない経過 (ミリ秒) */
  readonly uptime: () => number;
}

export interface AppLockState {
  /** `checking` の間も、中身を見せない */
  readonly phase: 'checking' | 'open' | 'locked';
  /** 設定を読めなかった。`checking` のまま、もう一度試してもらう */
  readonly unreadable: StorageErrorCode | null;
  /** 選んでいなければ null */
  readonly delay: LockDelay | null;
  /** 確かめに使えるパスキーがあり、このブラウザで使えるか */
  readonly canUsePasskey: boolean;
  /** 裏に回っている間、中身を隠す */
  readonly covered: boolean;
  readonly busy: 'passkey' | 'recovery-key' | null;
  readonly problem: Problem | null;
  /** パスキーがなくなったので、設定を切った */
  readonly turnedOff: boolean;
}

export type AppLockMethod = 'passkey' | { readonly recoveryKey: string };

export type AppLockControl = ReturnType<typeof createAppLock>;

/** 中身か、開いた鍵の続きを出している画面。まだ決まっていないときも入れる */
const HOLDS_CONTENT: readonly View['screen'][] = [
  'starting',
  'open',
  'key-unlock',
  'new-email',
  'new-email-code',
  'restore-by-email',
  'new-recovery-key',
  'new-recovery-key-check',
  'passkey-setup',
  'passkey-login-only',
];

/**
 * 「開くときにパスキーで確かめる」。画面を隠すだけで、鍵には触らない (docs/stage-2.md の「画面のロック」)。
 *
 * - 照らすのに使うものは、はじめに端末から読んでおく。端末の DB やサーバーが答えなくても、確かめられる
 * - 確かめは、始めたものが最後の 1 つだけ効く。返ってこない認証器を待たずに、やり直せる
 */
export function createAppLock(ports: AppLockPorts) {
  const { store, tabs, leftOpen, now, uptime } = ports;
  const listeners = new Set<() => void>();
  let state: AppLockState = {
    phase: 'checking',
    unreadable: null,
    delay: null,
    canUsePasskey: false,
    covered: false,
    busy: null,
    problem: null,
    turnedOff: false,
  };
  let lock: AppLock | null = null;
  /** 設定を読む間に `returned` が控えを消すので、先に受け取っておく */
  const beforeReload = leftOpen.take();
  /** 確かめを始めるか、やめるたびに進める */
  let turn = 0;
  let loaded: Promise<void> = Promise.resolve();
  let away: { at: number; uptime: number; onErrand: boolean } | null = null;
  /** アプリの操作の続きで、画面を離れるかもしれない */
  let errand: { startedAt: number } | null = null;
  let view: View = { screen: 'starting' };
  let account = '';
  let refreshed = '';

  /** 待つ間に変わることがあるので、毎回見る */
  const isIn = (phase: AppLockState['phase']) => state.phase === phase;

  const update = (change: Partial<AppLockState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  const adopt = (next: AppLock | null, change: Partial<AppLockState> = {}) => {
    lock = next;
    update({
      delay: next?.delay ?? null,
      canUsePasskey: ports.authenticator.supported && (next?.passkeys.length ?? 0) > 0,
      ...change,
    });
  };

  /** 呼んでから、返した関数を呼ぶか、本人が画面に触るまでの間に離れても、すぐには求めない */
  function expectAway(): () => void {
    const mine = { startedAt: uptime() };
    errand = mine;
    return () => {
      if (errand === mine) errand = null;
    };
  }

  async function during<T>(work: () => Promise<T>): Promise<T> {
    const end = expectAway();
    try {
      return await work();
    } finally {
      end();
    }
  }

  /** パスキーの画面で離れたことが分かる認証器。アプリのほかの所でも、これを使う */
  const authenticator: Authenticator = {
    ...ports.authenticator,
    create: (options) => during(() => ports.authenticator.create(options)),
    get: (options) => during(() => ports.authenticator.get(options)),
  };

  function lockNow(): void {
    turn += 1;
    leftOpen.keep(null);
    update({ phase: 'locked', covered: false, busy: null, problem: null });
  }

  function open(): void {
    update({ phase: 'open', covered: away !== null && lock !== null, problem: null });
  }

  /** 離れたときの続き。時間がたっていたら閉じる */
  function check(): void {
    if (!away || !lock || state.phase !== 'open') return;
    const limit = away.onErrand ? Math.max(lock.delay, ERRAND) : lock.delay;
    // 時計を戻されても、短く数えない
    const elapsed = Math.max(Math.abs(now() - away.at), uptime() - away.uptime);
    if (elapsed >= limit) lockNow();
  }

  /**
   * 開いたまま読み直して、選んだ長さがたっていないか。見えない間に起動したときは、離れた時刻を
   * 数え直して延ばさないように、求める
   */
  function isJustReloaded(found: AppLock): boolean {
    const left = beforeReload;
    if (!left || away || left.accountId !== found.accountId) return false;
    // 時計を戻されたら、負の数になる
    const elapsed = now() - left.at;
    return elapsed >= 0 && elapsed < found.delay;
  }

  /** 本人が、このアカウントの鍵を開けることを、端末だけで確かめる。開いた鍵は、すぐに消す */
  async function verify(method: AppLockMethod, keys: AppLockKeys, current: () => boolean) {
    if (method === 'passkey') {
      (await openWithPasskey(authenticator, keys.accountId, keys, current)).fill(0);
      return;
    }
    const recoveryKey = await parseRecoveryKey(method.recoveryKey);
    try {
      const accountKey = await openAccountKey(recoveryKey, keys.accountId, keys.recovery);
      if (!accountKey) throw new KeyMismatch('recovery-key-wrong');
      accountKey.fill(0);
    } finally {
      recoveryKey.fill(0);
    }
  }

  /** @returns やり直しや取り消しで無駄にならずに、最後まで済んだら true */
  async function attempt(
    method: AppLockMethod,
    work: (current: () => boolean) => Promise<void>,
  ): Promise<boolean> {
    turn += 1;
    const mine = turn;
    const current = () => mine === turn;
    update({ busy: method === 'passkey' ? 'passkey' : 'recovery-key', problem: null });
    let problem: Problem | null = null;
    try {
      await work(current);
    } catch (error) {
      problem = problemOf(error);
    }
    if (!current()) return false;
    update({ busy: null, problem });
    return problem === null;
  }

  /** 置いた設定を変える。ほかのタブが先に切っていたら、それに合わせる */
  async function change(accountId: string, next: (lock: AppLock) => AppLock | null) {
    const kept = await store.update(accountId, next);
    // 書く間に閉じたら、切ったことは開いた後に読み直す。いま捨てると、開くのに使うものがなくなる
    if (kept || !isIn('locked')) adopt(kept);
    tabs.announce();
  }

  /** パスキーがなくなったら切る。閉じている間は、開くまで待つ */
  async function dropUnusable(): Promise<void> {
    if (state.phase !== 'open' || !lock || lock.passkeys.length > 0) return;
    const { accountId } = lock;
    adopt(null, { turnedOff: true });
    try {
      // 待つ間に、ほかのタブで足したパスキーがあれば残す
      const kept = await store.update(accountId, (held) =>
        held.passkeys.length > 0 ? held : null,
      );
      if (kept) adopt(kept, { turnedOff: false });
      tabs.announce();
    } catch {
      // 次に開いたときに、また切る
    }
  }

  /** ほかのタブが変えたか、鍵を置き直したかもしれない */
  async function reread(): Promise<void> {
    if (!isIn('open')) return release();
    const found = await store.load().catch(() => undefined);
    // 読めなければ、いまの設定のまま続ける
    if (found === undefined || !isIn('open')) return;
    adopt(found);
  }

  /** 閉じている間に、守るものがこの端末からなくなっていたら、確かめずに開く */
  async function release(): Promise<void> {
    if (!isIn('locked') || holdsContent()) return;
    const found = await store.load().catch(() => undefined);
    // 鍵が消えていても、メモリの中身がまだ画面に残っていれば開かない
    if (found !== null || !isIn('locked') || holdsContent()) return;
    turn += 1;
    adopt(null, { busy: null });
    open();
  }

  const isLockOf = (accountId: string) => lock?.accountId === accountId;

  const holdsContent = (): boolean =>
    view.screen === 'open' ? isLockOf(view.account.accountId) : HOLDS_CONTENT.includes(view.screen);

  /** ほかの端末で変わったパスキーと復旧キーに合わせる。閉じている間も行う */
  async function refresh(): Promise<void> {
    if (!lock) return;
    const { accountId } = lock;
    try {
      const { rpId, passkeys, recovery, ...found } = await ports.keys();
      if (found.accountId !== accountId) return;
      const next = await store.update(accountId, (held) => ({ ...held, rpId, passkeys, recovery }));
      // 待つ間に、切ったか、別の人の設定に替わったかもしれない
      if (next && isLockOf(accountId)) adopt(next);
      else if (!next) await reread();
    } catch {
      // つながったら、また聞く
    }
    await dropUnusable();
  }

  tabs.listen(() => void reread());

  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: (): AppLockState => state,
    authenticator,
    expectAway,

    /** 起動したときと、読めなかった後に。分かるまでは、中身を見せない */
    start(): Promise<void> {
      if (state.phase !== 'checking') return Promise.resolve();
      update({ unreadable: null });
      loaded = store.load().then(
        (found) => {
          if (state.phase !== 'checking') return;
          adopt(found, { phase: found && !isJustReloaded(found) ? 'locked' : 'open' });
        },
        (error: unknown) => {
          update({ unreadable: error instanceof StorageError ? error.code : 'storage' });
        },
      );
      return loaded;
    },

    /** アカウントの状態が変わるたびに呼ぶ */
    follow({ view: next, checks }: Pick<IdentityState, 'view' | 'checks'>): void {
      view = next;
      if (view.screen !== 'open') {
        refreshed = '';
        account = '';
        // ログアウトしたら、消えた設定を覚えたままにしない
        void reread();
        return;
      }
      const opened = `${view.account.accountId} ${String(view.account.deviceId)}`;
      const isNew = opened !== account;
      account = opened;
      const mark = view.connection === 'online' ? `${opened} ${String(checks)}` : '';
      const isDue = mark !== '' && mark !== refreshed;
      refreshed = mark;
      if (!isNew && !isDue) return;
      void loaded.then(async () => {
        if (isNew) await reread();
        if (isDue) await refresh();
      });
    },

    /** 画面が見えなくなった */
    left(): void {
      if (away) return;
      const onErrand = errand !== null && uptime() - errand.startedAt < ERRAND;
      away = { at: now(), uptime: uptime(), onErrand };
      if (state.phase === 'open' && lock) {
        leftOpen.keep({ accountId: lock.accountId, at: away.at });
        update({ covered: true });
      }
      check();
    },
    /** 見えないままでも、時間がたったら閉じる */
    check,
    /** また見えるようになった。描かれる前に呼ぶ */
    returned(): void {
      check();
      away = null;
      leftOpen.keep(null);
      if (state.covered) update({ covered: false });
      void reread();
    },
    /** 本人が画面に触った。撮影などは、もう終わっている */
    touched(): void {
      errand = null;
    },

    /** 閉じた画面を開く */
    async unlock(method: AppLockMethod): Promise<void> {
      const keys = lock;
      if (state.phase !== 'locked' || !keys) return;
      const isOpen = await attempt(method, (current) => verify(method, keys, current));
      if (!isOpen) return;
      open();
      // 閉じている間に、ほかのタブが切ったり、長さを変えたりしたかもしれない
      await reread();
      await dropUnusable();
    },

    /** 始めたパスキーで 1 度確かめ、通ったら入れる。つながっているときだけできる */
    enable: (): Promise<boolean> =>
      attempt('passkey', async (current) => {
        const keys = await ports.keys();
        if (keys.passkeys.length === 0) throw new KeyMismatch('passkey-no-keys');
        await verify('passkey', keys, current);
        if (!current()) return;
        const next = { ...keys, delay: FIRST_DELAY };
        if (!(await store.save(next))) throw new StorageError('storage');
        adopt(next, { turnedOff: false });
        tabs.announce();
      }),

    async disable(method: AppLockMethod): Promise<boolean> {
      const keys = lock;
      if (state.phase !== 'open' || !keys) return false;
      return attempt(method, async (current) => {
        await verify(method, keys, current);
        if (current()) await change(keys.accountId, () => null);
      });
    },

    /** @param method 長くするときは要る。短くするだけなら null でよい */
    async setDelay(delay: LockDelay, method: AppLockMethod | null): Promise<boolean> {
      const keys = lock;
      if (state.phase !== 'open' || !keys) return false;
      if (method === null && delay > keys.delay) return false;
      return attempt(method ?? 'passkey', async (current) => {
        if (method) await verify(method, keys, current);
        if (!current()) return;
        await change(keys.accountId, (held) =>
          // ほかのタブが先に短くしていたら、確かめずに長くしない
          method === null && delay > held.delay ? held : { ...held, delay },
        );
      });
    },

    /** 設定の確かめをやめる。認証器の返事は待たない */
    cancel(): void {
      turn += 1;
      update({ busy: null, problem: null });
    },

    /** 切ったことを読んだ */
    dismiss(): void {
      update({ turnedOff: false });
    },
  };
}
