import type { LibraryPorts } from '../application/ports.ts';

const NAME = 'torisetsu-library';

/** 同じ端末で開いている、ほかのタブとのやりとり。変わったことだけを伝え、中身や ID は送らない */
export function libraryTabs(): Pick<
  LibraryPorts,
  'tabs' | 'sendAlone' | 'placeAlone' | 'manualAlone' | 'later'
> {
  const channel = new BroadcastChannel(NAME);
  return {
    sendAlone: (work) => navigator.locks.request(`${NAME}-send`, work),
    placeAlone: (work) => navigator.locks.request(`${NAME}-place`, work),
    manualAlone: (work) => navigator.locks.request(`${NAME}-manual`, work),
    tabs: {
      announce: () => {
        channel.postMessage(null);
      },
      listen: (listener) => {
        channel.addEventListener('message', () => {
          listener();
        });
      },
    },
    later: (delay, work) => {
      const timer = setTimeout(work, delay);
      return () => {
        clearTimeout(timer);
      };
    },
  };
}
