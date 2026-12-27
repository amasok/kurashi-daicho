// よそに置いた書類のリンク: 貼る、開く、直す、外す、重なり、書き出し。製品と URL は架空のもの
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import {
  add,
  button,
  exportedFiles,
  pressReady,
  row,
  secondDevice,
  sent,
  tab,
  title,
} from './support/library.ts';
import { openNewDocument } from './support/photos.ts';

test.beforeEach(() => {
  // 登録と鍵の計算を、何度か挟む
  test.setTimeout(120_000);
});

const MANUAL_URL = 'https://drive.example.com/file/1?from=share';
const linkTo = (page: Page, url: string) => page.locator(`.rows a[href="${url}"]`);

async function openLinkForm(page: Page): Promise<void> {
  await openNewDocument(page);
  await button(page, 'リンクを貼る').click();
  await expect(title(page, 'リンクを貼る')).toBeVisible();
}

async function paste(page: Page, url: string, part: { type?: string; name?: string } = {}) {
  await openLinkForm(page);
  if (part.type) await button(page, part.type).click();
  await page.getByLabel('URL', { exact: true }).fill(url);
  if (part.name !== undefined) await page.getByLabel('書類の名前').fill(part.name);
  await pressReady(page, '保存する');
  await expect(button(page, '編集')).toBeVisible();
}

/** よそへの要求を数え、決まった画面を返す */
async function watchOutside(context: BrowserContext): Promise<string[]> {
  const requests: string[] = [];
  await context.route(/^https:\/\//, async (route) => {
    requests.push(route.request().url());
    await route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<title>よその画面</title>',
    });
  });
  return requests;
}

test('リンクを貼ると、説明書があるものとして扱い、押したときだけ外で開く', async ({
  page,
  context,
}) => {
  const outside = await watchOutside(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-171@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await expect(page.getByText('説明書がまだありません')).toBeVisible();

  await openLinkForm(page);
  await expect(page.getByText('開くにはネットがいります')).toBeVisible();
  await expect(page.getByText('元の場所で消したり移したりすると')).toBeVisible();
  await fits(page);
  const url = page.getByLabel('URL', { exact: true });
  for (const [typed, message] of [
    ['', '「https://」で始まる'],
    ['javascript:alert(1)', '「https://」で始まる'],
    ['http://example.com/', '「https://」で始まる'],
    ['https://user:pass@example.com/', 'ユーザー名やパスワードの入った'],
    ['https://example.com/'.padEnd(2049, 'a'), '2,048 文字まで'],
  ] as const) {
    await url.fill(typed);
    await pressReady(page, '保存する');
    await expect(page.getByRole('alert').getByText(message)).toBeVisible();
    await expect(url).toBeFocused();
  }
  await url.fill(MANUAL_URL);
  await page.getByLabel('書類の名前').fill('');
  await pressReady(page, '保存する');
  await sent(page);

  // 名前を空にすると、種類の名前になる
  const link = linkTo(page, MANUAL_URL);
  await expect(link).toContainText('説明書');
  await expect(link).toContainText('リンク / drive.example.com');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(page.getByText('説明書がまだありません')).toHaveCount(0);
  await fits(page);
  expect(outside).toEqual([]);

  const popup = page.waitForEvent('popup');
  await link.click();
  const opened = await popup;
  await expect(opened).toHaveTitle('よその画面');
  expect(await opened.evaluate(() => window.opener === null && document.referrer === '')).toBe(
    true,
  );
  expect(outside).toEqual([MANUAL_URL]);
  await expect(button(page, '編集')).toBeVisible();
});

test('電波がない所で貼り、直し、外せる。外したものは「消したもの」に入らない', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-172@example.com');
  await add(page, { 製品の名前: '加湿器' });
  await page.context().setOffline(true);
  await expect(page.getByText('オフラインです')).toBeVisible();
  await paste(page, 'https://example.com/receipt', { type: 'レシート', name: '店のレシート' });
  await expect(page.getByText('つながると開けます')).toBeVisible();
  await page.context().setOffline(false);
  await sent(page);

  await page.getByRole('link', { name: '店のレシート のリンクを直す' }).click();
  await expect(title(page, 'リンクを直す')).toBeVisible();
  await expect(button(page, 'レシート')).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('URL', { exact: true }).fill('https://example.com/moved');
  await pressReady(page, '保存する');
  await expect(linkTo(page, 'https://example.com/moved')).toContainText('店のレシート');
  await sent(page);

  await page.getByRole('link', { name: '店のレシート のリンクを直す' }).click();
  await pressReady(page, 'このリンクを外す');
  await expect(page.getByText('元の場所にある書類は消えません')).toBeVisible();
  await fits(page);
  await pressReady(page, '外す');
  await expect(button(page, '編集')).toBeVisible();
  await expect(linkTo(page, 'https://example.com/moved')).toHaveCount(0);
  await expect(page.getByText('説明書がまだありません')).toBeVisible();
  await sent(page);
  await tab(page, '設定').click();
  await page.getByRole('link', { name: /消したもの/ }).click();
  await expect(title(page, '消したもの')).toBeVisible();
  await expect(page.getByText('店のレシート')).toHaveCount(0);
});

test('2 台で同じリンクを直したら、残すほうを選ぶ。書き出しにも入る', async ({ browser, page }) => {
  const email = 'e2e-173@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '炊飯器' });
  await paste(page, MANUAL_URL);
  await sent(page);
  const second = await secondDevice(await browser.newContext(), email, code, recoveryKey);
  await second.setViewportSize({ width: 390, height: 844 });
  await row(second, '炊飯器').click();
  await expect(linkTo(second, MANUAL_URL)).toBeVisible();

  await second.context().setOffline(true);
  const change = async (at: Page, url: string) => {
    await at.getByRole('link', { name: '説明書 のリンクを直す' }).click();
    await at.getByLabel('URL', { exact: true }).fill(url);
    await pressReady(at, '保存する');
    await expect(linkTo(at, url)).toBeVisible();
  };
  await change(page, 'https://example.com/first');
  await sent(page);
  await change(second, 'https://example.com/second');
  await second.context().setOffline(false);
  await second.getByRole('link', { name: '残すほうを選ぶ' }).click();
  await expect(second.getByText('炊飯器の「リンク」は')).toBeVisible();
  await expect(second.getByText('https://example.com/first')).toBeVisible();
  // 選ぶ画面では、押せるリンクにしない
  await expect(second.locator('main a[href^="https:"]')).toHaveCount(0);
  await fits(second);
  await pressReady(second, 'これを残す');
  await expect(linkTo(second, 'https://example.com/second')).toBeVisible();
  await sent(second);

  await tab(second, '設定').click();
  await second.getByRole('link', { name: /全部書き出す/ }).click();
  const files = await exportedFiles(second, recoveryKey);
  expect(files.get('自分だけ/products.csv')?.toString('utf8')).toContain(
    '説明書 説明書 https://example.com/second',
  );
  expect(files.get('自分だけ/products.json')?.toString('utf8')).toContain(
    '"https://example.com/second"',
  );
});
