const KEY = 'torisetsu-hide-amounts';

export interface HiddenAmountsState {
  readonly hidden: boolean;
  /** 選んだことを、この端末に覚えられた。false なら、開き直すと元に戻る */
  readonly kept: boolean;
}

/** 金額を隠すかどうか。端末ごとに持ち、サーバーには送らない */
export interface HiddenAmounts {
  subscribe: (listener: () => void) => () => void;
  state: () => HiddenAmountsState;
  hide: (hidden: boolean) => void;
}

export type AmountsBrowser = Pick<Window, 'addEventListener' | 'localStorage'>;

/** 隠した金額が一瞬でも見えないように、はじめて描くより前に、待たずに読む */
export function watchHiddenAmounts(browser: AmountsBrowser = window): HiddenAmounts {
  const listeners = new Set<() => void>();
  let state: HiddenAmountsState = { hidden: read(browser) ?? false, kept: true };
  const update = (next: HiddenAmountsState) => {
    if (next.hidden === state.hidden && next.kept === state.kept) return;
    state = next;
    for (const listener of listeners) listener();
  };
  // 覚えられなかったときは、開いている間の選んだものを残す
  const reread = () => {
    const hidden = read(browser);
    if (state.kept && hidden !== null) update({ hidden, kept: true });
  };
  // ほかのタブで変えたら、開いたままの画面も合わせる。止まっていたページには知らせが来ない
  browser.addEventListener('storage', reread);
  browser.addEventListener('pageshow', reread);
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => state,
    hide: (hidden) => {
      let kept = true;
      try {
        if (hidden) browser.localStorage.setItem(KEY, '1');
        else browser.localStorage.removeItem(KEY);
      } catch {
        kept = false;
      }
      update({ hidden, kept });
    },
  };
}

/** @returns 読めなければ null */
function read(browser: AmountsBrowser): boolean | null {
  try {
    return browser.localStorage.getItem(KEY) !== null;
  } catch {
    return null;
  }
}
