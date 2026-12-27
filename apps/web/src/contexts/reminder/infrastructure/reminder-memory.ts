import type { Kept, ReminderMemory } from '../application/ports.ts';

const KEY = 'torisetsu-reminder';
const ANSWERED_KEY = 'torisetsu-reminder-answered';

/** 端末に覚えておくもの。読めないときと壊れているときは、ないものとして扱う */
export function reminderMemory(browser: Pick<Window, 'localStorage'> = window): ReminderMemory {
  const read = (key: string) => {
    try {
      return browser.localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const write = (key: string, value: string) => {
    try {
      browser.localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  };
  return {
    load() {
      try {
        const kept = JSON.parse(read(KEY) ?? 'null') as unknown;
        return isKept(kept) ? kept : null;
      } catch {
        return null;
      }
    },
    save: (kept) => write(KEY, JSON.stringify(kept)),
    clear() {
      try {
        browser.localStorage.removeItem(KEY);
      } catch {
        // 読めないなら、残っていても使わない
      }
    },
    answered: () => read(ANSWERED_KEY) !== null,
    answer() {
      write(ANSWERED_KEY, '1');
    },
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function isKept(value: unknown): value is Kept {
  if (!isObject(value) || typeof value.accountId !== 'string' || !isObject(value.sent))
    return false;
  const { device } = value;
  return (
    device === null ||
    (isObject(device) &&
      (device.endpoint === null || typeof device.endpoint === 'string') &&
      Array.isArray(device.muted) &&
      device.muted.every((id) => typeof id === 'string'))
  );
}
