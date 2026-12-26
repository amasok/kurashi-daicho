import type { IdentityPorts, TabMessage } from '../application/ports.ts';

const NAME = 'torisetsu-identity';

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
