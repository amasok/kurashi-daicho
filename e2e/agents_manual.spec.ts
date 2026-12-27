// エージェントが渡した URL の説明書: 取ってくる、保存する、失敗、取得元。製品も取得元も架空のもの。
// 外の URL は見に行かない。サーバーが取ってくるところは、apps/worker/test/manuals.test.ts で確かめる
import { expect, type Page, test } from '@playwright/test';
import { note } from './support/agents.ts';
import { putFoundManual } from './support/found-manual.ts';
import { fits, signUp } from './support/identity.ts';
import { pressReady, row, sent, tab } from './support/library.ts';
import { pages } from './room/support/pdfs.ts';

test.beforeEach(() => {
  test.setTimeout(120_000);
});

const MANUALS = '**/api/library/manuals';
const URL = `https://manuals.example.com/${'long-folder-name/'.repeat(8)}kt-1.pdf?file=${'0123456789'.repeat(8)}`;

const answerPdf = (page: Page, body: Buffer) =>
  page.route(MANUALS, (route) =>
    route.fulfill({ status: 200, contentType: 'application/octet-stream', body }),
  );
const answerRefusal = (page: Page, reason: string, retryable = false) =>
  page.route(MANUALS, (route) =>
    route.fulfill({ status: 422, json: { error: 'manual_refused', reason, retryable } }),
  );
const source = (page: Page) => page.getByText('説明書の取得元：manuals.example.com');

test('開くと説明書を取ってきて保存し、電波がなくても開ける。取得元を確かめられる', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey } = await signUp(page, 'e2e-185@example.com');
  const released = Promise.withResolvers<undefined>();
  const asked: unknown[] = [];
  await page.route(MANUALS, async (route) => {
    asked.push(route.request().postDataJSON());
    await released.promise;
    await route.fulfill({
      status: 200,
      contentType: 'application/octet-stream',
      body: Buffer.from(pages(2)),
    });
  });
  await putFoundManual(page, recoveryKey, { name: '架空のケトル', url: URL });
  await page.reload();
  await tab(page, '一覧').click();
  await row(page, '架空のケトル').click();
  await expect(page.getByRole('heading', { name: '説明書を取ってきています' })).toBeVisible();
  await expect(note(page)).toContainText('説明書');
  await fits(page);
  released.resolve(undefined);

  const open = page.getByRole('link', { name: '説明書を開く' });
  await expect(open).toBeVisible({ timeout: 20_000 });
  await sent(page);
  expect(asked).toEqual([{ url: URL }]);

  // ドメインだけを見せ、押すと URL の全体
  await expect(page.getByText(URL)).toBeHidden();
  await source(page).click();
  await expect(page.getByText(URL)).toBeVisible();
  await fits(page);
  await pressReady(page, '合っています');
  await expect(note(page)).toHaveCount(0);
  await expect(source(page)).toBeVisible();
  await sent(page);

  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(open).toBeVisible();
  await page.context().setOffline(true);
  await open.click();
  await expect(page.getByRole('img', { name: /1 ページ/ }).first()).toBeVisible({
    timeout: 20_000,
  });
});

test('取ってこられなければ理由を出し、もう一度頼める', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey } = await signUp(page, 'e2e-186@example.com');
  await answerRefusal(page, 'not_found');
  await putFoundManual(page, recoveryKey, { name: '架空のケトル', url: URL });
  await page.reload();
  await tab(page, '一覧').click();
  await row(page, '架空のケトル').click();
  await expect(page.getByText('取得元に、もうありませんでした')).toBeVisible();
  await expect(page.getByRole('link', { name: '説明書を撮る' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'PDF を選ぶ', exact: true })).toBeVisible();
  await expect(source(page)).toBeVisible();
  await fits(page);
  await sent(page);

  // %PDF- で始まるが、壊れている
  await answerPdf(page, Buffer.from('%PDF-1.7\nこわれた中身'));
  await pressReady(page, 'もう一度取ってくる');
  await expect(page.getByText('ファイルが壊れているかもしれません')).toBeVisible({
    timeout: 20_000,
  });
  await sent(page);

  await answerPdf(page, Buffer.from(pages(1)));
  await pressReady(page, 'もう一度取ってくる');
  await expect(page.getByRole('link', { name: '説明書を開く' })).toBeVisible({ timeout: 20_000 });
});

test('自分の側の理由なら、失敗にせずに待つ', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey } = await signUp(page, 'e2e-187@example.com');
  await page.route(MANUALS, (route) =>
    route.fulfill({ status: 429, json: { error: 'daily_limit_reached' } }),
  );
  await putFoundManual(page, recoveryKey, { name: '架空のケトル', url: URL });
  await page.reload();
  await tab(page, '一覧').click();
  await row(page, '架空のケトル').click();
  await expect(page.getByRole('heading', { name: '説明書を待っています' })).toBeVisible();
  await expect(page.getByText('今日は、説明書を取ってこられる回数に達しました')).toBeVisible();
  await fits(page);
  await page.context().setOffline(true);
  await expect(page.getByText('つながると、エージェントが見つけた PDF')).toBeVisible();
  await tab(page, '一覧').click();
  await expect(row(page, '架空のケトル')).toBeVisible();
});
