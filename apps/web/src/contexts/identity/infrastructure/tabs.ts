import type { AppLockPorts, LeftOpenNote } from '../application/app-lock.ts';
import type { IdentityPorts, TabMessage } from '../application/ports.ts';

const NAME = 'torisetsu-identity';
const APP_LOCK = 'torisetsu-app-lock';
const LEFT_OPEN = 'torisetsu-app-lock-left';

/** 同じ端末で開いている、ほかのタブとのやりとり。鍵や ID は送らない */
export function browserTabs(): Pick<IdentityPorts, 'tabs' | 'exclusive'> {
  const channel = new BroadcastChannel(NAME);
  return {
    exclusive: (work) => navigator.locks.request(NAME, work),
    tabs: {
      announce: (message) => {
        channel.postMessage(message);
      },
      listen: (listener) => {
        channel.addEventListener('message', ({ data }: MessageEvent<TabMessage>) => {
          listener(data);
        });
      },
    },
  };
}

/** 画面のロックの設定が変わったことだけを伝える */
export function appLockTabs(): AppLockPorts['tabs'] {
  const channel = new BroadcastChannel(APP_LOCK);
  return {
    announce: () => {
      channel.postMessage('changed');
    },
    listen: (listener) => {
      channel.addEventListener('message', () => {
        listener();
      });
    },
  };
}

/** 複製したタブと、閉じてから開き直したタブにも控えは写るので、読み直しだけを見分ける */
const isReload = ({ performance }: NoteBrowser): boolean => {
  const [entry] = performance.getEntriesByType('navigation');
  return (entry as PerformanceNavigationTiming | undefined)?.type === 'reload';
};

type NoteBrowser = Pick<Window & typeof globalThis, 'sessionStorage' | 'performance'>;

/** 読み直しの前に開いていたことの控え。時刻とアカウントの ID だけで、読めなければ、閉じるほうに倒す */
export function leftOpenNote(browser: NoteBrowser = window): LeftOpenNote {
  return {
    take: () => {
      try {
        const text = browser.sessionStorage.getItem(LEFT_OPEN);
        browser.sessionStorage.removeItem(LEFT_OPEN);
        if (!isReload(browser)) return null;
        const { accountId, at } = (JSON.parse(text ?? 'null') ?? {}) as Record<string, unknown>;
        return typeof accountId === 'string' && typeof at === 'number' ? { accountId, at } : null;
      } catch {
        return null;
      }
    },
    keep: (left) => {
      try {
        if (left) browser.sessionStorage.setItem(LEFT_OPEN, JSON.stringify(left));
        else browser.sessionStorage.removeItem(LEFT_OPEN);
      } catch {
        // 控えられなければ、読み直したときに求める
      }
    },
  };
}
