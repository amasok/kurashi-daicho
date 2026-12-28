import type { ReminderPorts, SignalsPorts } from '../application/ports.ts';

const NAME = 'torisetsu-reminder';
const SIGNALS_NAME = 'torisetsu-reminder-signals';

/** ほかのタブと順番に動かすことと、画面に順番を譲ること */
export const reminderTabs = (): Pick<ReminderPorts, 'exclusive' | 'pause'> => ({
  exclusive: (work) => navigator.locks.request(NAME, work),
  pause: () =>
    new Promise((resolve) => {
      setTimeout(resolve);
    }),
});

export const signalsTabs = (): Pick<SignalsPorts, 'exclusive' | 'later'> => ({
  exclusive: (work) => navigator.locks.request(SIGNALS_NAME, work),
  later: (delay, work) => {
    const timer = setTimeout(work, delay);
    return () => {
      clearTimeout(timer);
    };
  },
});
