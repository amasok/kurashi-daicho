import type { Page } from '@playwright/test';

const KEY = 'fake-push';

/**
 * ブラウザの許可と、通知のサービスの代わり。試験用の Chromium には、本物の宛先を作る仕組みがない。
 * 宛先は、読み直しても残るように、localStorage に置く
 */
export async function fakePush(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    // 画面のない Chromium は、許しても「断った」と答える
    Object.defineProperty(Notification, 'permission', {
      get: () => localStorage.getItem(`${key}-permission`) ?? 'default',
    });
    Notification.requestPermission = () => {
      localStorage.setItem(`${key}-permission`, 'granted');
      return Promise.resolve('granted');
    };
    type Made = { endpoint: string; key: number[] };
    const read = () => JSON.parse(localStorage.getItem(key) ?? 'null') as Made | null;
    const toSubscription = ({ endpoint, key: bytes }: Made) => ({
      endpoint,
      options: { applicationServerKey: new Uint8Array(bytes).buffer },
      unsubscribe: () => {
        localStorage.removeItem(key);
        return Promise.resolve(true);
      },
    });
    Object.assign(PushManager.prototype, {
      getSubscription: () => {
        const made = read();
        return Promise.resolve(made && toSubscription(made));
      },
      subscribe: ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
        const made = {
          endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
          key: Array.from(applicationServerKey),
        };
        localStorage.setItem(key, JSON.stringify(made));
        return Promise.resolve(toSubscription(made));
      },
    });
  }, KEY);
}

/** この端末のブラウザに、宛先があるか */
export const hasTarget = (page: Page): Promise<boolean> =>
  page.evaluate((key) => localStorage.getItem(key) !== null, KEY);

export interface Reminder {
  enabled: boolean;
  subscription: { mutedVaultIds: string[] } | null;
  vaults: { id: string; wanted: boolean; current: { change: number } | null }[];
}

/** サーバーにある、この端末の様子 */
export const reminderOf = async (page: Page): Promise<Reminder> =>
  (await (await page.request.get('/api/reminder')).json()) as Reminder;
