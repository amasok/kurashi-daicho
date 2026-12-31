// 積立の一覧 (docs/assets.md の「積立の一覧」)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import { fill, pressReady, startNew, tab, title } from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 360, height: 800 });
});

const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();

/** どの幅でもはみ出さないことを確かめ、PLAN_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  for (const width of [320, 1200, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await fits(page);
    if (process.env.PLAN_SHOTS) {
      // 下のタブが重ならない高さ
      await page.setViewportSize({ width, height: 1700 });
      await page.screenshot({
        path: `${process.env.PLAN_SHOTS}/${name}-${String(width)}.png`,
        fullPage: true,
      });
    }
  }
}

interface Fund {
  readonly name: string;
  readonly holder: string;
  readonly wrapper: string;
  readonly amount?: string;
  readonly day?: string;
  /** 今月から数えた、はじめの月 */
  readonly from?: number;
  readonly reinvests?: boolean;
}

async function register(page: Page, { name, holder, wrapper, ...plan }: Fund): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, '投資信託');
  await choose(page, wrapper);
  const known = page.getByRole('radio', { name: holder, exact: true });
  const other = page.getByRole('radio', { name: 'ほかの人', exact: true });
  if ((await known.count()) > 0) await known.check();
  else if ((await other.count()) > 0) {
    await other.check();
    await fill(page, { ほかの人の名前: holder });
  } else await fill(page, { だれのもの: holder });
  await fill(page, { 名前: name, 証券口座: 'あおば証券', '数（口）': '10000' });
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await page.getByRole('link', { name: /積立・再投資$/ }).click();
  if (plan.amount !== undefined) {
    await choose(page, '積み立てる');
    await fill(page, { '毎月の額（円）': plan.amount });
    await page.getByLabel('積立の設定日').selectOption(plan.day ?? '10');
    const month = await page.evaluate((count) => {
      const now = new Date();
      const then = new Date(now.getFullYear(), now.getMonth() + count, 1);
      return `${String(then.getFullYear())}-${String(then.getMonth() + 1).padStart(2, '0')}`;
    }, plan.from ?? 0);
    await page.getByLabel('どの月の分から記録するか（約定の日）').selectOption(month);
  }
  if (plan.reinvests) {
    await choose(page, '再投資する');
    await page.getByRole('checkbox', { name: '6月', exact: true }).check();
  }
  await pressReady(page, '保存する');
  await expect(section(page, '持ち分')).toContainText(
    plan.amount === undefined ? '分配金は再投資' : '積立 毎月',
  );
}

test('積立の設定を、合計と一緒に一覧で見られ、しぼれて、直しに行けて、隠せる', async ({ page }) => {
  await signUp(page, 'e2e-482@example.com');
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  const [growth, monthly] = ['NISA 成長投資枠', 'NISA つみたて投資枠'];
  await register(page, {
    ...{ name: 'ほしぞら全世界株式', holder: 'はると', wrapper: monthly },
    ...{ amount: '50000', day: '20', from: -2, reinvests: true },
  });
  await register(page, {
    ...{ name: 'みどり先進国株式', holder: 'みお', wrapper: growth },
    ...{ amount: '30000', day: '5' },
  });
  await register(page, {
    ...{ name: 'あおぞらバランス', holder: 'はると', wrapper: '特定口座' },
    ...{ amount: '7000', day: '10', from: 2 },
  });
  await register(page, {
    ...{ name: 'こもれび債券', holder: 'みお', wrapper: '特定口座', reinvests: true },
  });

  await tab(page, 'お金').click();
  const entrance = page.getByRole('link', { name: /積立の一覧/ });
  await expect(entrance).toContainText('80,000円');
  await look(page, '01-money');
  await entrance.click();
  await expect(title(page, '積立の一覧')).toBeVisible();
  const total = page.locator('.asset-totals');
  await expect(total).toContainText('80,000円');
  await expect(page.getByRole('list', { name: '口座の区分ごとの額' })).toContainText('50,000円');
  await expect(page.getByText(/これから始まる積立が 1 つ/)).toContainText('7,000円');
  const rows = section(page, '毎月の積立').getByRole('listitem');
  await expect(rows.locator('div > strong')).toHaveText([
    ...['みどり先進国株式', 'あおぞらバランス', 'ほしぞら全世界株式'],
  ]);
  await expect(rows.nth(2)).toContainText('値段を待っている分が');
  await expect(rows.nth(2)).toContainText('次の決算日は');
  await expect(section(page, '再投資だけ').getByRole('listitem')).toHaveCount(1);
  await look(page, '02-plans');

  await page.getByRole('main').getByRole('checkbox', { name: 'みお' }).check();
  await expect(total).toContainText('30,000円');
  await expect(rows).toHaveCount(1);
  await page.getByRole('main').getByRole('checkbox', { name: 'みんな' }).check();

  // 直すと、一覧へ戻る。来月から額が変わっても、合計は今月の額
  await rows.nth(2).getByRole('link').click();
  await fill(page, { '毎月の額（円）': '60000' });
  const from = page.getByLabel('どの月の分から記録するか（約定の日）');
  const next = await page.evaluate(() => {
    const now = new Date();
    const then = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return `${String(then.getFullYear())}-${String(then.getMonth() + 1).padStart(2, '0')}`;
  });
  await from.selectOption(next);
  await pressReady(page, '保存する');
  await expect(title(page, '積立の一覧')).toBeVisible();
  await expect(rows.nth(2)).toContainText('60,000円');
  await expect(total).toContainText('80,000円');
  await expect(page.getByText('これから設定が変わる積立が 1 つあります。')).toBeVisible();
  await look(page, '03-changing');

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, 'お金').click();
  await entrance.click();
  await expect(rows.nth(2)).toContainText('ほしぞら全世界株式');
  await expect(page.locator('main.dividends')).not.toContainText(/\d円/);
  await look(page, '04-hidden');
  expect(errors).toEqual([]);
});
