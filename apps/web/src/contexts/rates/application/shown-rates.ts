import type { UsdRate } from '@torisetsu/domain/rates';
import type { Rates } from './rates.ts';

// 画面に出している間の、ドル円。どの画面でも同じ値を使い、画面を移るたびに読み直さない

export interface ShownRatesState {
  /** `waiting` は、まだ読んでいないか、読んでいるところ */
  readonly status: 'waiting' | 'ready' | 'failed';
  /** 日付の順。読めていなければ空 */
  readonly rates: readonly UsdRate[];
}

export interface ShownRates {
  readonly subscribe: (listener: () => void) => () => void;
  readonly state: () => ShownRatesState;
  /** ドル建てのものを出すときに呼ぶ。読めなかった後に呼べば、読み直す */
  readonly need: () => void;
}

export function showRates(rates: Pick<Rates, 'all' | 'subscribe'>): ShownRates {
  const listeners = new Set<() => void>();
  let state: ShownRatesState = { status: 'waiting', rates: [] };
  let isNeeded = false;
  /** 後から読み始めたものだけを使う */
  let turn = 0;

  const read = async () => {
    turn += 1;
    const mine = turn;
    const next = await rates.all().then(
      (all): ShownRatesState => ({ status: 'ready', rates: all }),
      // 前に読めていれば、それを使い続ける
      (): ShownRatesState => (state.status === 'ready' ? state : { status: 'failed', rates: [] }),
    );
    if (mine !== turn || next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };

  // 使っていなければ、読まない
  rates.subscribe(() => {
    if (isNeeded) void read();
  });
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => state,
    need() {
      if (isNeeded && state.status !== 'failed') return;
      isNeeded = true;
      void read();
    },
  };
}
