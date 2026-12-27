import type { ReminderPorts } from '../application/ports.ts';

const NAME = 'torisetsu-reminder';

/** ほかのタブと順番に動かすことと、画面に順番を譲ること */
export const reminderTabs = (): Pick<ReminderPorts, 'exclusive' | 'pause'> => ({
  exclusive: (work) => navigator.locks.request(NAME, work),
  pause: () =>
    new Promise((resolve) => {
      setTimeout(resolve);
    }),
});
