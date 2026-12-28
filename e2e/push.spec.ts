// 通知の文。Service Worker・端末の DB・暗号は本物で、通知を届けることと、サーバーの答えだけを差し替える。
// 中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signOut, signUp } from './support/identity.ts';
import { fill, openDetails, pressReady, sent, startNew, tab, title } from './support/library.ts';
import { fakePush, pushWorker, type PushWorker } from './support/push.ts';

const WATER = '植木に水をやる';
const PLAIN = ['お知らせがあります', '開いて確かめてください。'];
const HIDDEN = ['リマインダーがあります', ''];
const NAMES = '期限の名前を出す';

test.beforeEach(async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

async function addDaily(page: Page): Promise<void> {
  await tab(page, '期限').click();
  await startNew(page, 'リマインダー');
  await page.getByLabel('やること', { exact: true }).fill(WATER);
  await page.getByRole('radio', { name: '毎日' }).check();
  await page.getByLabel('時', { exact: true }).selectOption('23');
  await page.getByLabel('分', { exact: true }).selectOption('45');
  await pressReady(page, '保存する');
  await expect(title(page, WATER)).toBeVisible();
  await sent(page);
}

interface Answer {
  enabled: boolean;
  accountId: string;
  vaults: { id: string; signals: { id: string; version: number }[] }[];
  deadlines: boolean;
}

/** その人のリマインダーが、いま鳴っているという答え */
async function ringing(page: Page): Promise<Answer> {
  const found = (await (await page.request.get('/api/reminder/signals')).json()) as Answer;
  const vaults = found.vaults.map(({ id, signals }) => ({
    ...{ id, signals: signals.map((signal) => ({ id: signal.id, version: 1 })) },
  }));
  return { enabled: true, accountId: found.accountId, vaults, deadlines: false };
}

/** サーバーの答えを決め、書こうとしたことを数える。時計は 1 日進め、今日の回が過ぎたことにする */
async function prepare({ worker }: PushWorker, ahead = 864e5): Promise<void> {
  await worker.evaluate((offset) => {
    const { now } = Date;
    Date.now = () => now() + offset;
    const writes: string[] = [];
    Object.assign(self, { writes });
    const database = IDBDatabase.prototype;
    const transaction: IDBDatabase['transaction'] = Reflect.get(database, 'transaction');
    database.transaction = function (stores, mode, options) {
      if (mode !== 'readonly') writes.push(String(mode));
      return transaction.call(this, stores, mode, options);
    };
  }, ahead);
}

type Reply = { status?: number; body: unknown } | 'hang' | 'offline';
const answerWith = ({ worker }: PushWorker, reply: Reply) =>
  worker.evaluate((next) => {
    const asked: string[] = [];
    Object.assign(self, {
      asked,
      fetch: (url: string, { signal }: RequestInit) => {
        asked.push(url);
        if (next === 'offline') return Promise.reject(new TypeError('届かない'));
        if (next === 'hang') {
          return new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              reject(new DOMException('', 'TimeoutError'));
            });
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify(next.body), { status: next.status ?? 200 }),
        );
      },
    });
  }, reply);
const listOf = ({ worker }: PushWorker, name: 'asked' | 'writes') =>
  worker.evaluate((key) => (self as unknown as Record<string, string[]>)[key], name);

/** 1 つ届けて、出たものを返す。1 つだけであることも確かめる */
async function notified(sw: PushWorker) {
  const before = (await sw.shown()).length;
  await sw.push();
  await expect.poll(async () => (await sw.shown()).length).toBe(before + 1);
  return (await sw.shown())[before];
}

/** 端末の DB の 1 つの行を、直に書き換える。`null` なら消す */
const rewrite = (
  page: Page,
  [database, store]: [string, string],
  key: string | string[],
  value: unknown,
) =>
  page.evaluate(
    ([name, table, at, next]) =>
      new Promise<unknown>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => {
          const rows = request.result.transaction(table, 'readwrite').objectStore(table);
          const found = rows.get(at);
          found.onsuccess = () => {
            if (next === null) rows.delete(at);
            else rows.put(next, at);
          };
          rows.transaction.oncomplete = () => {
            request.result.close();
            resolve(found.result ?? null);
          };
          rows.transaction.onerror = () => {
            reject(new Error('書けない'));
          };
        };
      }),
    [database, store, key, value] as [string, string, string | string[], unknown],
  );

test('控えから文を出し、どんなときも 1 つだけ出す。端末の DB には書かず、作らない', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-329@example.com');
  await addDaily(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const answer = await ringing(page);
  const vaultId = answer.vaults[0]?.id ?? '';
  const id = answer.vaults[0]?.signals[0]?.id ?? '';
  const sw = await pushWorker(context, page);
  await prepare(sw);
  await answerWith(sw, { body: answer });
  expect(await notified(sw)).toEqual([WATER, '']);
  expect(await listOf(sw, 'asked')).toEqual(['/api/reminder/signals?now=1']);
  await answerWith(sw, { body: { ...answer, deadlines: true } });
  expect(await notified(sw)).toEqual([WATER, '期限の近いものもあります']);

  // サーバーの答えのせいで、文を出せない
  const newer = { ...answer, vaults: [{ id: vaultId, signals: [{ id, version: 2 }] }] };
  await answerWith(sw, { body: newer });
  expect(await notified(sw)).toEqual(HIDDEN);
  const replies: Reply[] = [
    { body: { ...answer, accountId: crypto.randomUUID() } },
    { body: { ...answer, vaults: 'x' } },
    { status: 401, body: {} },
    { status: 503, body: answer },
    'offline',
  ];
  for (const reply of replies) {
    await answerWith(sw, reply);
    expect(await notified(sw)).toEqual(PLAIN);
  }
  await answerWith(sw, 'hang');
  const [started, count] = [Date.now(), (await sw.shown()).length];
  await sw.push();
  await expect.poll(async () => (await sw.shown()).length, { intervals: [100] }).toBe(count + 1);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect((await sw.shown()).at(-1)).toEqual(PLAIN);

  // 控えのせいで、文を出せない
  await answerWith(sw, { body: answer });
  const products: [string, string] = ['torisetsu-library', 'products'];
  const key = [answer.accountId, vaultId, id];
  const row = await rewrite(page, products, key, { format: 1, product: { id } });
  for (const broken of [{ format: 1 }, { format: 2, product: {} }, 'x', null]) {
    await rewrite(page, products, key, broken);
    expect(await notified(sw)).toEqual(HIDDEN);
  }
  await rewrite(page, products, key, row);
  expect(await notified(sw)).toEqual([WATER, '']);

  // 鍵を使ってはいけない間は、サーバーにも聞かない
  const flags: [string, string] = ['torisetsu', 'flags'];
  const now = Date.now();
  const blocks: [string, unknown][] = [
    ['logout-pending', true],
    ['idle-lock', { lastUsedAt: now + 864e5, locked: true }],
    ['idle-lock', { lastUsedAt: now - 1_000, locked: false }],
  ];
  for (const [flag, value] of blocks) {
    await rewrite(page, flags, flag, value);
    await answerWith(sw, { body: answer });
    expect(await notified(sw), flag).toEqual(PLAIN);
    expect(await listOf(sw, 'asked')).toEqual([]);
    await rewrite(page, flags, flag, null);
  }
  expect(await notified(sw)).toEqual([WATER, '']);

  // DB がなければ、作らない
  await page.goto('about:blank');
  const databases = () =>
    sw.worker.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name));
  for (const name of ['torisetsu-library', 'torisetsu']) {
    await sw.worker.evaluate(
      (database) =>
        new Promise((resolve, reject) => {
          const request = indexedDB.deleteDatabase(database);
          request.onsuccess = resolve;
          request.onerror = reject;
        }),
      name,
    );
    expect(await notified(sw)).toEqual(name === 'torisetsu' ? PLAIN : HIDDEN);
    expect(await databases()).not.toContain(name);
  }
  expect(await listOf(sw, 'writes')).toEqual([]);
});

test('ログアウトすると、同じ答えでも文を出さない', async ({ context, page }) => {
  await signUp(page, 'e2e-330@example.com');
  await addDaily(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const answer = await ringing(page);
  const sw = await pushWorker(context, page);
  await prepare(sw);
  await answerWith(sw, { body: answer });
  expect(await notified(sw)).toEqual([WATER, '']);
  await tab(page, '一覧').click();
  await signOut(page);
  expect(await notified(sw)).toEqual(PLAIN);
});

test('設定で選んだ端末だけが、期限の名前を出す。切ると、記録の ID も消す', async ({
  context,
  page,
}) => {
  await fakePush(page);
  await signUp(page, 'e2e-331@example.com');
  // 30 日前に知らせるので、今日になる
  const dueOn = await page.evaluate(() =>
    new Date(Date.now() + 30 * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }),
  );
  await tab(page, '期限').click();
  await startNew(page, '家');
  await openDetails(page);
  await fill(page, { 名前: '架空の給湯器', 次の点検の日: dueOn });
  await pressReady(page, '保存する');
  await expect(title(page, '架空の給湯器')).toBeVisible();
  await sent(page);

  await tab(page, '設定').click();
  const names = page.getByRole('switch', { name: NAMES });
  await expect(names).toHaveCount(0);
  const main = page.getByRole('switch', { name: 'この端末に知らせる' });
  await expect(main).toHaveAttribute('aria-disabled', 'false');
  await main.click();
  await expect(names).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText('鍵のかかった画面にも出ます')).toBeVisible();

  const answer = { ...(await ringing(page)), deadlines: true };
  const sw = await pushWorker(context, page);
  await prepare(sw, 0);
  await answerWith(sw, { body: answer });
  expect(await notified(sw)).toEqual(['期限の近いものがあります', '']);
  // つながっていなくても変えられる
  await context.setOffline(true);
  await names.click();
  await expect(names).toHaveAttribute('aria-checked', 'true');
  await context.setOffline(false);
  const named = ['架空の給湯器の点検の期限が近づいています', ''];
  await expect.poll(() => notified(sw)).toEqual(named);
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    const directory = process.env.REMINDER_SHOTS;
    if (!directory || width === 320) continue;
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      const path = `${directory}/20-names-${String(width)}-${colorScheme}.png`;
      await page.screenshot({ path, fullPage: true });
    }
    await page.emulateMedia({ colorScheme: null });
  }
  await page.reload();
  await tab(page, '設定').click();
  await expect(names).toHaveAttribute('aria-checked', 'true');
  await names.click();
  await expect(names).toHaveAttribute('aria-checked', 'false');
  await expect.poll(() => notified(sw)).toEqual(['期限の近いものがあります', '']);
});
