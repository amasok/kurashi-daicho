// リマインダーの画面。サーバーは本物で、通知は送らない。中身は架空のもの
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { admit, finish, found, person } from './support/household.ts';
import { fits, signUp } from './support/identity.ts';
import { button, pressReady, sent, startNew, tab, title } from './support/library.ts';

const WATER = '植木に水をやる';
const DONE = '**/api/reminder/signals/*/*/done';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

/** どの幅でもはみ出さないことを確かめ、TODO_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.TODO_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    if (!directory || width === 320) continue;
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      const path = `${directory}/${name}-${String(width)}-${colorScheme}.png`;
      await page.screenshot({ path, fullPage: true });
    }
    await page.emulateMedia({ colorScheme: null });
  }
}

const today = (page: Page) => page.getByRole('region', { name: 'きょうのリマインダー' });
const doneButton = (page: Page, name = WATER) => button(page, `「${name}」をやった`);

/** 毎日、日が変わる前の時刻に知らせる。今日のこれからの回が、いつもある */
async function addDaily(page: Page, name = WATER, more?: () => Promise<void>): Promise<void> {
  await tab(page, '期限').click();
  await startNew(page, 'リマインダー');
  await page.getByLabel('やること', { exact: true }).fill(name);
  await page.getByRole('radio', { name: '毎日' }).check();
  await page.getByLabel('時', { exact: true }).selectOption('23');
  await page.getByLabel('分', { exact: true }).selectOption('45');
  await more?.();
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await sent(page);
}

interface Signals {
  enabled: boolean;
  vaults: { id: string; signals: { id: string; doneThrough: number | null }[] }[];
}
const signalsOf = async (page: Page) => {
  const body = (await (await page.request.get('/api/reminder/signals')).json()) as Signals;
  return body.vaults.flatMap(({ signals }) => signals);
};

/** どのタブが送ってもよいように、`context` で数える */
function countDone(context: BrowserContext): () => number {
  let count = 0;
  context.on('response', (response) => {
    if (/\/signals\/.+\/done$/.test(response.url()) && response.ok()) count += 1;
  });
  return () => count;
}

test('登録すると最初の画面と一覧に出て、直しても残り、「やった」で消える', async ({ page }) => {
  await signUp(page, 'e2e-305@example.com');
  await tab(page, '期限').click();
  await expect(today(page)).toHaveCount(0);
  await pressReady(page, '登録');
  await expect(page.getByRole('button', { name: /^リマインダー/ })).toContainText(WATER);
  await look(page, '01-kinds');
  await page.getByRole('button', { name: /^リマインダー/ }).click();
  await look(page, '02-form-once');
  await page.getByRole('radio', { name: '曜日' }).check();
  await look(page, '03-form-weekly');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const days = await page
      .getByRole('group', { name: '曜日' })
      .locator('label')
      .evaluateAll((labels) =>
        labels.map((label) => {
          const { top, height } = label.getBoundingClientRect();
          return { top, height };
        }),
      );
    expect(days).toHaveLength(7);
    expect(new Set(days.map(({ top }) => top)).size, String(width)).toBe(1);
    for (const day of days) expect(day.height).toBeGreaterThanOrEqual(44);
  }

  // 過ぎた日時は、直してもらう
  await page.getByLabel('やること', { exact: true }).fill(WATER);
  await page.getByRole('radio', { name: '1 回だけ' }).check();
  await page.getByLabel('日', { exact: true }).fill('2026-01-01');
  await button(page, '保存する').click();
  await expect(page.getByRole('alert').getByText('過ぎた日時です')).toBeVisible();
  await expect(page.getByLabel('日', { exact: true })).toBeFocused();

  await page.getByRole('radio', { name: '毎日' }).check();
  await page.getByLabel('時', { exact: true }).selectOption('23');
  await page.getByLabel('分', { exact: true }).selectOption('45');
  await pressReady(page, '保存する');
  await expect(title(page, WATER)).toBeVisible();
  await sent(page);
  await expect(page.getByText('毎日 23:45')).toBeVisible();
  await expect.poll(async () => (await signalsOf(page)).length).toBe(1);
  // 足した直後に、止まっているとは言わない
  await expect(page.getByText('お知らせが止まっています')).toHaveCount(0);
  await look(page, '04-detail');

  await button(page, '直す').click();
  await page.getByLabel('メモ', { exact: true }).fill('ベランダも');
  await expect(page.getByRole('radio', { name: '毎日' })).toBeChecked();
  await pressReady(page, '保存する');
  await expect(page.getByText('ベランダも')).toBeVisible();
  await sent(page);

  await tab(page, '期限').click();
  await expect(today(page)).toContainText(WATER);
  await expect(today(page)).toContainText('今日 23:45');
  await look(page, '05-today');
  await tab(page, '一覧').click();
  await expect(page.getByRole('link', { name: WATER })).toContainText('毎日 23:45');
  await look(page, '06-list');

  await tab(page, '期限').click();
  await doneButton(page).click();
  await expect(today(page)).toHaveCount(0);
  await expect.poll(async () => (await signalsOf(page))[0]?.doneThrough).toBeTruthy();
  await page.reload();
  await expect(button(page, '登録')).toHaveAttribute('aria-disabled', 'false');
  await expect(today(page)).toHaveCount(0);
});

test('オフラインで押した「やった」は、2 つのタブがあっても、つながると 1 回だけ送る', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-306@example.com');
  await addDaily(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const other = await context.newPage();
  await other.goto('/');
  await expect(today(other)).toContainText(WATER);
  await tab(page, '期限').click();
  const count = countDone(context);

  await context.setOffline(true);
  await doneButton(page).click();
  await expect(today(page)).toHaveCount(0);
  await expect(page.getByText('まだ送っていません')).toBeVisible();
  await look(page, '07-done-offline');
  await tab(page, '設定').click();
  await button(page, 'ログアウト').click();
  await expect(page.getByText('まだ送っていない変更が 1 件あります')).toBeVisible();

  const arrived = context.waitForEvent('response', (response) => response.url().endsWith('/done'));
  await context.setOffline(false);
  expect((await arrived).status()).toBe(204);
  await tab(page, '期限').click();
  await expect(page.getByText('まだ送っていません')).toHaveCount(0);
  await other.reload();
  await expect(button(other, '登録')).toHaveAttribute('aria-disabled', 'false');
  await expect(today(other)).toHaveCount(0);
  await expect.poll(count).toBe(1);
});

test('断られた「やった」は画面に戻し、送れなかったと伝える', async ({ page }) => {
  await signUp(page, 'e2e-307@example.com');
  await addDaily(page);
  await tab(page, '期限').click();
  await page.route(DONE, (route) => route.fulfill({ status: 403, json: { error: 'forbidden' } }));
  await doneButton(page).click();
  await expect(page.getByText(`「${WATER}」の「やった」は送れませんでした。`)).toBeVisible();
  await expect(today(page)).toContainText(WATER);
  await look(page, '08-refused');
  await button(page, '閉じる').click();
  await expect(page.getByText('送れませんでした')).toHaveCount(0);
});

test('サーバーの合図がなくなっていたら伝え、「もう一度知らせる」で直る', async ({ page }) => {
  await signUp(page, 'e2e-308@example.com');
  await addDaily(page);
  await expect.poll(async () => (await signalsOf(page)).length).toBe(1);
  const [signal] = await signalsOf(page);
  await page.request.post('/cdn-cgi/explorer/api/d1/database/DB/raw', {
    data: { sql: 'DELETE FROM reminder_signals WHERE record_id = ?', params: [signal?.id] },
  });
  expect(await signalsOf(page)).toEqual([]);
  await page.reload();
  await expect(page.getByText('お知らせが止まっています')).toBeVisible();
  await look(page, '09-stopped');
  await button(page, 'もう一度知らせる').click();
  await expect(page.getByText('お知らせが止まっています')).toHaveCount(0);
  await expect.poll(async () => (await signalsOf(page)).length).toBe(1);
  await sent(page);
  await expect(page.getByText('お知らせが止まっています')).toHaveCount(0);
});

test('使えるか聞けない間は、合図なしで送らず、聞けたら合図も一緒に送る', async ({ page }) => {
  await signUp(page, 'e2e-319@example.com');
  await expect.poll(async () => (await signalsOf(page)).length).toBe(0);
  const SIGNALS = '**/api/reminder/signals';
  let asked = 0;
  await page.route(SIGNALS, (route) => {
    asked += 1;
    return route.fulfill({ status: 500, body: '' });
  });
  const bodies: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().includes('/products/')) {
      bodies.push(request.postData() ?? '');
    }
  });
  await page.reload();
  await expect.poll(() => asked).toBeGreaterThan(0);
  const before = asked;
  await tab(page, '期限').click();
  await startNew(page, 'リマインダー');
  await page.getByLabel('やること', { exact: true }).fill(WATER);
  await page.getByRole('radio', { name: '毎日' }).check();
  await pressReady(page, '保存する');
  await expect(title(page, WATER)).toBeVisible();
  // 送る前に、もう一度聞いて、断られた
  await expect.poll(() => asked).toBeGreaterThan(before);
  expect(bodies).toEqual([]);

  // 間を空けて送り直すのを待たずに、開き直す
  await page.unroute(SIGNALS);
  await page.reload();
  await expect.poll(async () => (await signalsOf(page)).length).toBe(1);
  await sent(page);
  expect(bodies).toHaveLength(1);
  expect(JSON.parse(bodies[0] ?? '')).toHaveProperty('signal');
});

test('見るだけの人は、自分あてに「やった」だけを押せる', async ({ browser }) => {
  const [aoi, sora] = await Promise.all([
    person(browser, 'e2e-309@example.com'),
    person(browser, 'e2e-310@example.com'),
  ]);
  await found(aoi);
  await admit(aoi, sora, 'そら', { role: '見るだけ' });
  const { page } = aoi;
  await addDaily(page, 'ごみを出す', async () => {
    await page.getByRole('radio', { name: /みどり家/ }).check();
    await page.getByRole('radio', { name: '人を選ぶ' }).check();
    await page.getByRole('checkbox', { name: 'そら' }).check();
    await look(page, '10-form-people');
  });
  await expect(page.getByText('あなた、そら', { exact: true })).toBeVisible();
  await addDaily(page, 'あおいだけの用事', async () => {
    await page.getByRole('radio', { name: /みどり家/ }).check();
  });

  const guest = sora.page;
  await guest.goto('/');
  await expect(today(guest)).toContainText('ごみを出す');
  await expect(today(guest)).not.toContainText('あおいだけの用事');
  await today(guest).getByRole('link', { name: 'ごみを出す' }).click();
  await expect(doneButton(guest, 'ごみを出す')).toBeVisible();
  await expect(button(guest, '直す')).toHaveCount(0);
  await expect(button(guest, 'このリマインダーを消す')).toHaveCount(0);
  await look(guest, '11-view-only');
  // 幅を戻した直後は、広い画面の左の列がまだ残っている
  await expect(doneButton(guest, 'ごみを出す')).toHaveCount(1);
  await doneButton(guest, 'ごみを出す').click();
  await expect(doneButton(guest, 'ごみを出す')).toHaveCount(0);
  await expect
    .poll(async () => (await signalsOf(page)).filter(({ doneThrough }) => doneThrough).length)
    .toBe(1);
  await expect(guest.getByText('まだ送っていません')).toHaveCount(0);

  await tab(guest, '一覧').click();
  await guest.getByRole('link', { name: 'あおいだけの用事' }).click();
  await expect(title(guest, 'あおいだけの用事')).toBeVisible();
  await expect(doneButton(guest, 'あおいだけの用事')).toHaveCount(0);
  await finish([aoi, sora]);
});

test('機能が切なら、種類にも最初の画面にも出さず、設定の文も今のまま', async ({ page }) => {
  await page.route('**/api/reminder/signals', (route) =>
    route.fulfill({
      json: { enabled: false, accountId: crypto.randomUUID(), vaults: [] },
    }),
  );
  await signUp(page, 'e2e-311@example.com');
  await tab(page, '期限').click();
  await pressReady(page, '登録');
  await expect(page.locator('.kinds button strong')).toHaveText([
    ...['製品', '車', '家', '契約', '人', '消耗品', '資産'],
  ]);
  await page.goto('/settings');
  await expect(page.getByText('朝に、期限の近いものがあることだけを知らせます。')).toBeVisible();
  await expect(page.getByText('リマインダー')).toHaveCount(0);

  // 入でも、リマインダーが 1 つもなければ、最初の画面の並びは切のときと同じ
  await tab(page, '期限').click();
  await startNew(page, '家');
  await button(page, 'くわしく入れる').click();
  await page.getByLabel('名前', { exact: true }).fill('架空の給湯器');
  await page.getByLabel('次の点検の日', { exact: true }).fill('2027-12-01');
  await pressReady(page, '保存する');
  await expect(title(page, '架空の給湯器')).toBeVisible();
  await sent(page);
  const layout = async () => {
    await page.goto('/');
    await expect(button(page, '登録')).toHaveAttribute('aria-disabled', 'false');
    const list = page.locator('.list');
    await expect(list).toContainText('架空の給湯器');
    return list.evaluate((element) =>
      Array.from(element.querySelectorAll('*')).map((child) => {
        const { x, y, width, height } = child.getBoundingClientRect();
        return [child.tagName, x, y, width, height].join(' ');
      }),
    );
  };
  const before = (await layout()).filter((line) => !line.startsWith('DIV'));
  await page.unroute('**/api/reminder/signals');
  const asked = page.waitForResponse('**/api/reminder/signals');
  const after = (await layout()).filter((line) => !line.startsWith('DIV'));
  expect(((await (await asked).json()) as Signals).enabled).toBe(true);
  expect(after).toEqual(before);
});

test('お知らせの設定に、リマインダーも書く。6 つ目からは一覧で見る', async ({ page }) => {
  await signUp(page, 'e2e-312@example.com');
  for (let index = 1; index <= 6; index += 1) await addDaily(page, `用事 ${String(index)}`);
  await tab(page, '期限').click();
  await expect(today(page).getByRole('listitem')).toHaveCount(5);
  await look(page, '12-today-many');
  await button(page, 'すべて見る（ほか 1 件）').click();
  await expect(title(page, '一覧')).toBeVisible();
  await expect(page.getByText('6 件')).toBeVisible();
  await tab(page, '設定').click();
  await expect(page.getByText('期限とリマインダーを知らせます。')).toBeVisible();
  await look(page, '13-settings');
});
