import type { BrowserContext, Page, Worker } from '@playwright/test';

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

/** 動いている、本物の Service Worker */
export interface PushWorker {
  readonly worker: Worker;
  /** 中身のない通知を届ける */
  readonly push: (data?: string) => Promise<void>;
  /** 出そうとした通知の、題と本文 */
  readonly shown: () => Promise<[title: string, body: string | undefined][]>;
}

/** 画面のない Chromium は通知を許さないので、出そうとしたことを集める */
export async function pushWorker(context: BrowserContext, page: Page): Promise<PushWorker> {
  const started = context.serviceWorkers()[0] ?? context.waitForEvent('serviceworker');
  const cdp = await context.newCDPSession(page);
  const registered = new Promise<string>((resolve) => {
    cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      const active = versions.find(({ status }) => status === 'activated');
      if (active) resolve(active.registrationId);
    });
  });
  await cdp.send('ServiceWorker.enable');
  if (page.url() === 'about:blank') await page.goto('/');
  const registrationId = await registered;
  const worker = await started;
  await worker.evaluate(() => {
    const shown: unknown[] = [];
    Object.assign(self, { shown });
    Object.assign(ServiceWorkerRegistration.prototype, {
      showNotification: (title: string, { body }: NotificationOptions) => {
        shown.push([title, body]);
        return Promise.resolve();
      },
    });
  });
  const { origin } = new URL(page.url());
  return {
    worker,
    push: async (data = '') => {
      await cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId, data });
    },
    shown: () =>
      worker.evaluate(() => (self as unknown as { shown: [string, string | undefined][] }).shown),
  };
}
