import { mergeRates, type UsdRate } from '@torisetsu/domain/rates';

// 端末で使うドル円 (docs/assets.md の「種類の分け直しとドル建て」)。画面に付けた過去の分と、サーバーが
// その後に取った分を合わせる。どの日が要るかは、サーバーに伝えない

export interface KeptRates {
  /** 最後に受け取った時刻 (ミリ秒) */
  readonly checkedAt: number;
  readonly rates: readonly UsdRate[];
}

export interface RatesPorts {
  /** サーバーが取った分を、全部受け取る */
  readonly load: () => Promise<readonly UsdRate[]>;
  /** 画面に付けた、1999 年からの分。はじめて使うときに読む */
  readonly history: () => Promise<readonly UsdRate[]>;
  /** 端末の控え。読めなければ null で、書けなくても例外にしない */
  readonly memory: {
    readonly load: () => KeptRates | null;
    readonly save: (kept: KeptRates) => void;
  };
  readonly now: () => number;
}

export interface Rates {
  /** 前に受け取ってから半日たっていれば、受け取る。だめでも例外にせず、次に呼ばれたときにまた試す */
  readonly refresh: () => Promise<void>;
  /**
   * 日付の順の、すべてのレート。`rateOn` と `latestRate` に渡す。オフラインなら、前に受け取った分まで。
   * 過去の分を読めなければ例外にする。「その日のレートがない」と間違えて、空のまま残さないため
   */
  readonly all: () => Promise<readonly UsdRate[]>;
  /** 新しい分を受け取るたびに呼ぶ */
  readonly subscribe: (listener: () => void) => () => void;
}

/** サーバーが取るのは 1 日 1 回 */
const REFRESH_INTERVAL = 12 * 60 * 60 * 1000;

export function createRates({ load, history, memory, now }: RatesPorts): Rates {
  const listeners = new Set<() => void>();
  let loading: Promise<void> | undefined;
  /** 端末に控えられなくても、開いている間は使う */
  let received: KeptRates | undefined;
  let past: Promise<readonly UsdRate[]> | undefined;

  const keptRates = () => memory.load() ?? received;

  const receive = async () => {
    try {
      const rates = await load();
      received = { checkedAt: now(), rates };
      memory.save(received);
    } catch {
      return;
    }
    for (const listener of listeners) listener();
  };

  return {
    refresh() {
      const kept = keptRates();
      // 時計が戻っていたときも、受け取り直す
      if (kept && Math.abs(now() - kept.checkedAt) < REFRESH_INTERVAL) return Promise.resolve();
      loading ??= receive().finally(() => {
        loading = undefined;
      });
      return loading;
    },
    async all() {
      past ??= history().catch((error: unknown) => {
        // 次に呼ばれたときに、読み直す
        past = undefined;
        throw error;
      });
      return mergeRates(await past, keptRates()?.rates ?? []);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
