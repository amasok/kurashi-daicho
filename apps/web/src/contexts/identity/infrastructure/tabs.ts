import type { AppLockPorts } from '../application/app-lock.ts';
import type { IdentityPorts, TabMessage } from '../application/ports.ts';

const NAME = 'torisetsu-identity';
const APP_LOCK = 'torisetsu-app-lock';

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
