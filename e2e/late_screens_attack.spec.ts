// 後から読む画面を壊しにいく (docs/design.md の「後から読む画面」)。中身は架空のもの
import { expect, type Page, type Route, test } from '@playwright/test';
import { signUp } from './support/identity.ts';
import {
  add,
  button,
  enter,
  fill,
  openDetails,
  pressReady,
  row,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

const RECORDS = /\/assets\/record-screens-[^/]+\.js$/;
const MONEY = /\/assets\/money-screens-[^/]+\.js$/;
const SETTINGS = /\/assets\/settings-screens-[^/]+\.js$/;
const FAILED = 'この画面を読み込めませんでした';
const AGAIN = '招待のリンクは、読み直した後に、もう一度開いてください。';

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(() => {
  // 登録と鍵の計算を挟む
  test.setTimeout(120_000);
});

// 古い版のファイルがないとき、本番では、代わりに画面の HTML が返る
const gone = (route: Route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });

/** 画面の例外を集める */
function watchCrashes(page: Page): string[] {
  const crashes: string[] = [];
  page.on('pageerror', ({ message }) => {
    // Playwright が Service Worker の登録を止めると出る。本物のブラウザでは起きない
    if (!message.includes("reading 'waiting'")) crashes.push(message);
  });
  return crashes;
}

/** 開いたままの画面が、読み直されていないかを見る印 */
const mark = (page: Page) =>
  page.evaluate(() => {
    document.documentElement.dataset.mark = 'kept';
  });
const marked = (page: Page) => page.evaluate(() => document.documentElement.dataset.mark);

test.describe('読み込みを止める', () => {
  // Service Worker の中の通信は、止められない
  test.use({ serviceWorkers: 'block' });

  test('設定の塊だけが読めなくても、覚えない端末の未送信の変更は残り、読み直す前に確かめる', async ({
    page,
  }) => {
    const crashes = watchCrashes(page);
    await page.route(SETTINGS, gone);
    await signUp(page, 'e2e-496@example.com', { remember: false });
    await page.route('**/api/library/vaults/*/products/*', (route) =>
      route.request().method() === 'PUT' ? route.abort() : route.continue(),
    );
    await tab(page, '一覧').click();
    await enter(page, { 製品の名前: '架空の除湿機' });
    await mark(page);

    await tab(page, '設定').click();
    await expect(page.getByText(FAILED)).toBeVisible();
    // 記録の画面と入力は、そのまま使える
    await tab(page, '一覧').click();
    await row(page, '架空の除湿機').click();
    await expect(title(page, '架空の除湿機')).toBeVisible();
    await tab(page, '一覧').click();
    await startNew(page);
    await fill(page, { 製品の名前: '架空の掃除機' });
    await expect(page.getByLabel('製品の名前', { exact: true })).toHaveValue('架空の掃除機');
    // 種類を選ぶシートに戻るので、閉じる
    await button(page, '戻る').click();
    await button(page, 'やめる').click();

    await tab(page, '設定').click();
    await expect(page.getByText(FAILED)).toBeVisible();
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type());
      void dialog.dismiss();
    });
    await button(page, '読み直す').click();
    await expect.poll(() => dialogs).toEqual(['beforeunload']);
    expect(await marked(page)).toBe('kept');
    await tab(page, '一覧').click();
    await expect(row(page, '架空の除湿機')).toBeVisible();
    await expect(page.locator('.waiting').first()).toBeVisible();
    expect(crashes).toEqual([]);
  });

  test('招待のリンクで開いて設定の塊が読めないと、開き直すように伝え、そのとおりにすると開ける', async ({
    context,
    page,
  }) => {
    await signUp(page, 'e2e-497@example.com');
    const crashes = watchCrashes(page);
    const link = `/join#${'A'.repeat(43)}`;
    await page.route(SETTINGS, gone);
    await page.goto(link);
    await expect(page.getByText(FAILED)).toBeVisible();
    await expect(page.getByText(AGAIN)).toBeVisible();
    // 秘密は、アドレス欄に残さない
    expect(new URL(page.url()).hash).toBe('');

    await page.unroute(SETTINGS, gone);
    await button(page, '読み直す').click();
    await expect(page.getByText(FAILED)).toHaveCount(0);
    await expect(page.getByText(AGAIN)).toHaveCount(0);
    await expect(title(page, '保管庫に参加する')).toBeVisible();
    const again = await context.newPage();
    await again.goto(link);
    await expect(title(again, '保管庫に参加する')).toBeVisible();
    // 架空の秘密なので、サーバーに聞いた答えが出る
    await expect(again.getByText('このリンクは使えません')).toBeVisible();
    expect(crashes).toEqual([]);
  });

  test('お金と広い画面で、待ちと失敗の間に移っても、引き戻されず、ほかの欄は使える', async ({
    page,
  }) => {
    await signUp(page, 'e2e-300@example.com');
    await tab(page, '一覧').click();
    await add(page, { 製品の名前: '架空の炊飯器' });
    const crashes = watchCrashes(page);

    // 待っている間に移る。後から届いても、移った先のまま
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (const file of [RECORDS, MONEY]) {
      await page.route(file, async (route) => {
        await held;
        await route.continue();
      });
    }
    await page.goto('/list');
    const askedRecord = page.waitForRequest(RECORDS);
    await row(page, '架空の炊飯器').click();
    await askedRecord;
    await button(page, '戻る').click();
    await expect(row(page, '架空の炊飯器')).toBeVisible();
    const askedMoney = page.waitForRequest(MONEY);
    await page.goto('/money');
    const chunk = (await askedMoney).url();
    await expect(title(page, 'お金')).toBeVisible();
    await tab(page, '設定').click();
    await expect(title(page, '設定')).toBeVisible();
    release();
    await page.evaluate(async (url) => {
      await import(url);
    }, chunk);
    await expect(title(page, '設定')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/settings');

    // 広い画面で読めないとき。左のお金だけが失敗し、一覧と、横の「戻る」は使える
    await page.unrouteAll({ behavior: 'wait' });
    await page.route(RECORDS, gone);
    await page.route(MONEY, gone);
    await page.setViewportSize({ width: 1200, height: 844 });
    await page.goto('/money');
    await expect(page.getByRole('alert').filter({ hasText: FAILED })).toHaveCount(1);
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(2);
    await tab(page, '一覧').click();
    await row(page, '架空の炊飯器').click();
    await expect(page.locator('.detail-pane').getByText(FAILED)).toBeVisible();
    await expect(row(page, '架空の炊飯器')).toBeVisible();
    // 幅が替わっても、白くならない
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByText(FAILED)).toBeVisible();
    await page.setViewportSize({ width: 1200, height: 844 });
    await page.locator('.detail-pane').getByRole('button', { name: '戻る' }).click();
    await expect(page.getByText(FAILED)).toHaveCount(0);
    await expect(row(page, '架空の炊飯器')).toBeVisible();

    await page.unroute(RECORDS, gone);
    await page.unroute(MONEY, gone);
    await page.goto('/money');
    await expect(title(page, 'お金')).toBeVisible();
    await expect(page.getByText(FAILED)).toHaveCount(0);
    expect(crashes).toEqual([]);
  });

  test('お金の塊だけが読めなくても、記録は開け、失敗の表示を持ち越さず、読み直すと開ける', async ({
    page,
  }) => {
    await signUp(page, 'e2e-495@example.com');
    await tab(page, '一覧').click();
    await startNew(page);
    await openDetails(page);
    await fill(page, { 製品の名前: '架空の食洗機' });
    await page.getByLabel('保証の長さ').selectOption('終わりの日を入れる');
    await fill(page, { 保証の終わりの日: '2099-01-01' });
    await pressReady(page, '保存する');
    await expect(title(page, '架空の食洗機')).toBeVisible();
    await sent(page);
    const crashes = watchCrashes(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(MONEY, gone);
    await page.route(RECORDS, async (route) => {
      await held;
      await route.continue();
    });
    // 左に期限、右に配当の予定。右だけが失敗する
    await page.setViewportSize({ width: 1200, height: 844 });
    await page.goto('/money/dividends');
    const detail = page.locator('.detail-pane');
    await expect(detail.getByText(FAILED)).toBeVisible();
    // 時計を止めておく。「開いています」に替わると、持ち越した失敗も消えて、見分けられない
    await page.clock.install();
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
    await row(page, '架空の食洗機').click();
    await expect(page).toHaveURL(/\/products\//);
    // まだ待っているだけの記録に、お金の失敗を出さない
    await expect(page.getByText(FAILED)).toHaveCount(0);
    await page.clock.runFor(1_000);
    await expect(detail.getByText('開いています')).toBeVisible();
    release();
    await expect(title(page, '架空の食洗機')).toBeVisible();

    await page.goto('/money');
    await expect(page.locator('.list-pane').getByText(FAILED)).toBeVisible();
    await page.unroute(MONEY, gone);
    await button(page, '読み直す').click();
    await expect(title(page, 'お金')).toBeVisible();
    await expect(page.getByText(FAILED)).toHaveCount(0);
    await page.goto('/money/dividends');
    await expect(title(page, '配当の予定')).toBeVisible();
    expect(crashes).toEqual([]);
  });
});

test('先読みが失敗して電波が切れても、読み直せば、まだ開いていない画面が開ける', async ({
  context,
  page,
}) => {
  // Service Worker は、この画面をまだ受け持たない。画面からの読み込みだけを止める
  const lost = (route: Route) => route.abort('internetdisconnected');
  await page.route(RECORDS, lost);
  const failed = page.waitForEvent('requestfailed', {
    predicate: (request) => RECORDS.test(request.url()),
  });
  await signUp(page, 'e2e-320@example.com');
  await failed;
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.unroute(RECORDS, lost);
  await context.setOffline(true);

  await tab(page, '一覧').click();
  await page.getByRole('button', { name: '自分で登録する' }).click();
  await page.getByRole('button', { name: /^製品/ }).click();
  // ブラウザは、読めなかったことを覚えていることがある
  const problem = page.getByText(FAILED);
  await expect(problem.or(title(page, '製品を登録'))).toBeVisible();
  if (await problem.isVisible()) {
    await button(page, '読み直す').click();
    await page.getByRole('button', { name: /^製品/ }).click();
  }
  await expect(title(page, '製品を登録')).toBeVisible();
});
