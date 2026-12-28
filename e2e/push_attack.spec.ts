// 画面が端末の DB の版を上げている途中に、通知が続けて届く。Service Worker と DB は本物。中身は架空のもの
import { expect, test } from '@playwright/test';
import { signUp } from './support/identity.ts';
import { pressReady, sent, startNew, tab, title } from './support/library.ts';
import { pushWorker } from './support/push.ts';

const WATER = '植木に水をやる';
const PLAIN = ['お知らせがあります', '開いて確かめてください。'];

test('端末の DB が開くのを待たされても、届いた数だけ 5 秒のうちに出し、空けば文に戻る', async ({
  context,
  page,
}) => {
  test.setTimeout(180_000);
  await signUp(page, 'e2e-332@example.com');
  await tab(page, '期限').click();
  await startNew(page, 'リマインダー');
  await page.getByLabel('やること', { exact: true }).fill(WATER);
  await page.getByRole('radio', { name: '毎日' }).check();
  await page.getByLabel('時', { exact: true }).selectOption('23');
  await page.getByLabel('分', { exact: true }).selectOption('45');
  await pressReady(page, '保存する');
  await expect(title(page, WATER)).toBeVisible();
  await sent(page);
  await page.evaluate(() => navigator.serviceWorker.ready);

  const found = (await (await page.request.get('/api/reminder/signals')).json()) as {
    accountId: string;
    vaults: { id: string; signals: { id: string }[] }[];
  };
  const answer = {
    ...{ enabled: true, accountId: found.accountId, deadlines: false },
    vaults: found.vaults.map(({ id, signals }) => ({
      ...{ id, signals: signals.map((signal) => ({ id: signal.id, version: 1 })) },
    })),
  };
  const sw = await pushWorker(context, page);
  await sw.worker.evaluate((body) => {
    const { now } = Date;
    // 今日の回が過ぎたことにする
    Date.now = () => now() + 864e5;
    Object.assign(self, {
      fetch: () => Promise.resolve(new Response(JSON.stringify(body))),
    });
  }, answer);

  // 版を上げようとして、閉じない接続に止められている。後に開くものは、その後ろで待つ
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const first = indexedDB.open('torisetsu');
        first.onsuccess = () => {
          const held = first.result;
          const upgrade = indexedDB.open('torisetsu', held.version + 1);
          upgrade.onblocked = () => {
            resolve();
          };
          // 版は変えずに終える
          upgrade.onupgradeneeded = () => upgrade.transaction?.abort();
          upgrade.onerror = (event) => {
            event.preventDefault();
          };
          Object.assign(window, { held });
        };
      }),
  );
  const started = Date.now();
  await sw.push();
  await sw.push();
  await expect.poll(async () => (await sw.shown()).length, { intervals: [100] }).toBe(2);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(await sw.shown()).toEqual([PLAIN, PLAIN]);

  await page.evaluate(() => {
    (window as unknown as { held: IDBDatabase }).held.close();
  });
  await sw.push();
  await expect.poll(async () => (await sw.shown()).length).toBe(3);
  expect((await sw.shown()).at(-1)).toEqual([WATER, '']);
});
