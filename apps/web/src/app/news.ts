import { compareVersions, parseVersion } from './versions.ts';

const KEY = 'torisetsu-news-seen';

/** 「新しくなったこと」の知らせ。どの版まで見たかは、この端末の中だけに覚える */
export interface News {
  subscribe: (listener: () => void) => () => void;
  /** いまの版の知らせを、まだ見ていない */
  isUnseen: () => boolean;
  /** 知らせを閉じたか、画面を開いた */
  see: () => void;
  /** ログインしていない端末で開いた。覚えたものがなければ、いまの版から使い始めたことにする */
  begin: () => void;
}

export type NewsBrowser = Pick<Window, 'addEventListener' | 'localStorage'>;

export function watchNews(current: string = __APP_VERSION__, browser: NewsBrowser = window): News {
  const version = parseVersion(current);
  const listeners = new Set<() => void>();
  /** @returns まだ見ていなければ true。端末に置けないなら、開くたびに出てしまうので false */
  const read = (): boolean => {
    if (!version) return false;
    try {
      const seen = parseVersion(browser.localStorage.getItem(KEY) ?? '');
      return !seen || compareVersions(version, seen) > 0;
    } catch {
      return false;
    }
  };
  let unseen = read();
  const update = (next: boolean) => {
    if (next === unseen) return;
    unseen = next;
    for (const listener of listeners) listener();
  };
  const see = () => {
    // 前の版のまま開いているタブが、新しい版を見たことを消さない
    if (read()) {
      try {
        browser.localStorage.setItem(KEY, current);
      } catch {
        // 端末に置けなくても、開いている間は出さない
      }
    }
    update(false);
  };
  // ほかのタブで見たら、開いたままの画面からも消す。止まっていたページには知らせが来ない
  const reread = () => {
    if (!read()) update(false);
  };
  browser.addEventListener('storage', reread);
  browser.addEventListener('pageshow', reread);
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isUnseen: () => unseen,
    see,
    begin: () => {
      try {
        if (parseVersion(browser.localStorage.getItem(KEY) ?? '')) return;
      } catch {
        return;
      }
      see();
    },
  };
}
