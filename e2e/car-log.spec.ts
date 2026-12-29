// 車の給油とメンテを合わせて眺める画面 (docs/care.md の「車の記録」)。車と店は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import {
  button,
  fill,
  openDetails,
  pressReady,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const road = (page: Page) => section(page, '年表');
const summary = (page: Page) => section(page, 'まとめ');
const entrance = (page: Page) => page.getByRole('link', { name: '費用と燃費の動きを見る' });

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  // CSP に触れたときも、ここに出る
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

async function register(page: Page): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: 'あおぞら号' });
  await pressReady(page, '保存する');
  await expect(title(page, 'あおぞら号')).toBeVisible();
}

async function refuel(page: Page, days: number, fields: Record<string, string>, shop?: string) {
  await pressReady(page, '給油した');
  await fill(page, { 給油した日: await dayBefore(page, days), ...fields });
  if (shop !== undefined) {
    await page.getByText('店とメモを残す').click();
    await fill(page, { 店: shop });
  }
  await pressReady(page, '記録する');
  await expect(page.getByText(/の給油を記録しました。/)).toBeFocused();
}

async function care(page: Page, name: string, days: number, price: string): Promise<void> {
  await tab(page, 'やることを足す').click();
  await fill(page, { やること: name });
  await pressReady(page, '保存する');
  await pressReady(page, `${name}をやった`);
  await fill(page, { やった日: await dayBefore(page, days), 払った額: price });
  await pressReady(page, '記録する');
  await expect(page.getByText(/をやったことを記録しました。/)).toBeFocused();
}

/** 1 年より前の 1 回と、直近の 3 回の給油と、同じ日のメンテ 2 つ */
async function drive(page: Page): Promise<void> {
  await register(page);
  await expect(entrance(page)).toHaveCount(0);
  for (const [days, price, odometer, shop] of [
    [400, '4811', '40000', undefined],
    [80, '5100', '45000', 'みどり石油'],
    [45, '4977', '45450', 'ほしぞら商店'],
    [10, '5403', '45930', 'みどり石油'],
  ] as const) {
    const fields = { '量（L）': '30', 払った額: price, '走行距離（km）': odometer };
    await refuel(page, days, fields, shop);
  }
  await care(page, 'エアコンの掃除', 20, '2213');
  await care(page, 'ワイパーの交換', 20, '1819');
  await sent(page);
}

test('期間を切り替え、年表から 1 件を直して、同じ場所に帰る。どの幅でもはみ出さない', async ({
  page,
}) => {
  await signUp(page, 'e2e-359@example.com');
  const errors = watchErrors(page);
  await drive(page);
  const detail = new URL(page.url()).pathname;
  await entrance(page).click();
  await expect(title(page, '車の記録')).toBeFocused();
  await expect(page).toHaveURL(`${detail}/car-log`);

  // 給油 5,100 + 4,977 + 5,403 円と、メンテ 2,213 + 1,819 円
  await expect(summary(page)).toContainText('19,512円');
  await expect(summary(page)).toContainText('930 km');
  // はじめの給油は入れず、(4,977 + 5,403 + 4,032) 円 ÷ 930 km
  await expect(summary(page)).toContainText('15.5円');
  await expect(page.getByRole('img')).toHaveCount(3);
  await button(page, 'すべて').click();
  await expect(summary(page)).toContainText('24,323円');
  await expect(summary(page)).toContainText('5,930 km');
  const shops = section(page, '店ごとの 1 L の値段').getByRole('listitem');
  await expect(shops).toHaveText([/^ほしぞら商店1 回の平均166円$/, /^みどり石油2 回の平均175円$/]);

  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
  }

  const group = road(page).getByText('エアコンの掃除 ほか 1 件');
  await group.click();
  const wiper = road(page).getByRole('link', { name: /ワイパーの交換/ });
  await wiper.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(300);
  await wiper.click();
  await fill(page, { 払った額: '1919' });
  await pressReady(page, '保存する');
  await expect(wiper).toContainText('1,919円');
  await expect(button(page, 'すべて')).toHaveAttribute('aria-pressed', 'true');
  await expect(summary(page)).toContainText('24,423円');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);

  // 給油も、直す画面へ行って戻れる。前に入れた店が候補に出る
  await road(page)
    .getByRole('link', { name: /45,930 km/ })
    .click();
  await expect(page.locator('datalist option')).toHaveCount(2);
  await expect(page.locator('datalist option').first()).toHaveAttribute('value', 'みどり石油');
  await button(page, '戻る').click();
  await expect(road(page)).toBeVisible();
  await button(page, '戻る').click();
  await expect(title(page, 'あおぞら号')).toBeVisible();
  expect(errors).toEqual([]);
});

test('金額を隠すと、額のグラフも店の値段も出さない。つながっていなくても、手放した車でも開ける', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-367@example.com');
  const errors = watchErrors(page);
  await drive(page);
  const path = `${new URL(page.url()).pathname}/car-log`;
  await pressReady(page, '手放した');
  await pressReady(page, '手放したものに移す');
  await sent(page);
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: '金額を隠す' }).click();
  await page.goto(path);
  await expect(summary(page)).toContainText('•••円');
  await expect(section(page, '燃費の動き（km/L）')).toBeVisible();
  await expect(page.getByRole('img')).toHaveCount(1);
  await expect(section(page, '店ごとの 1 L の値段')).toHaveCount(0);
  await button(page, 'すべて').click();
  await road(page).getByText('エアコンの掃除 ほか 1 件').click();
  await expect(road(page).getByRole('link')).toHaveCount(0);
  // 絵の説明と、読み上げの文にも出さない
  const html = (await page.locator('.detail-pane').innerHTML()).replaceAll(',', '');
  for (const secret of [
    '4811',
    '5100',
    '4977',
    '5403',
    '2213',
    '1819',
    '15.5円',
    '166円',
    '175円',
  ]) {
    expect(html, secret).not.toContain(secret);
  }

  // 画面のファイルは、端末に置いてある
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await context.setOffline(true);
  await page.reload();
  await expect(road(page)).toContainText('エアコンの掃除 ほか 1 件');
  expect(errors.filter((text) => !text.includes('ERR_INTERNET_DISCONNECTED'))).toEqual([]);
});
