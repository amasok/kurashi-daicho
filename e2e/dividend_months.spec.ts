// 配当の、月ごとの棒と一覧 (docs/assets.md の「月ごとの棒」)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import { fill, pressReady, sent, startNew, tab, title } from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 360, height: 800 });
});

const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();
const amount = (page: Page) => page.getByLabel('1 株あたり（円、税を引く前）').first();

async function register(page: Page, name: string, quantity: string): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, '日本株');
  await choose(page, 'NISA 成長投資枠');
  await fill(page, { 名前: name, '数（株）': quantity });
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
}

async function plan(page: Page, each: string, month: number): Promise<void> {
  await tab(page, '配当を足す').click();
  await choose(page, '1 回');
  await amount(page).fill(each);
  await page.getByLabel('入るころ').selectOption(String(month));
  await pressReady(page, '保存する');
  await expect(section(page, '配当')).toContainText(`${String(month)}月ごろ`);
}

async function record(page: Page, on: string, each: string, received?: string): Promise<void> {
  await tab(page, '配当を足す').click();
  const actual = page.getByRole('radio', { name: '実際に入った額', exact: true });
  await actual.check();
  await page.getByLabel('入った日').fill(on);
  await amount(page).fill(each);
  if (received) await fill(page, { '手取りの合計（円、なくてもよい）': received });
  await pressReady(page, '保存する');
  await expect(section(page, '配当')).toContainText('実際の額');
}

/** 棒の上の額が、隣と重ならず、棒の枠からもはみ出さない */
const crowded = (page: Page) =>
  page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.month-yen')].map((label) => {
      const range = document.createRange();
      range.selectNodeContents(label);
      return { text: range.getBoundingClientRect(), bar: label.parentElement };
    });
    return boxes.filter(({ text, bar }, index) => {
      const next = boxes[index + 1]?.text;
      const top = bar?.getBoundingClientRect().top ?? 0;
      return (next && text.right > next.left + 0.5) || text.top < top - 0.5;
    }).length;
  });

const monthlyFits = (page: Page) =>
  page.locator('.month-scroll').evaluate((box) => box.scrollWidth <= box.clientWidth);

/** MONTH_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  for (const [width, colorScheme] of [
    [320, 'light'],
    [1200, 'light'],
    [360, 'dark'],
    [360, 'light'],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await fits(page);
    // 数字の途中で折り返さず、横にも送らずに読める
    expect(await monthlyFits(page)).toBe(true);
    expect(await crowded(page), `${name} ${String(width)}`).toBe(0);
    if (process.env.MONTH_SHOTS) {
      // 下のタブが重ならない高さ
      await page.setViewportSize({ width, height: 2400 });
      await section(page, '月ごと').screenshot({
        path: `${process.env.MONTH_SHOTS}/${name}-${String(width)}-${colorScheme}.png`,
      });
    }
  }
}

test('月ごとの棒と一覧が、実績・予想・優待に分かれ、年と優待を選べて、選んだものが残る', async ({
  page,
}) => {
  await signUp(page, 'e2e-481@example.com');
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  const today = await page.evaluate(() => new Date().toLocaleDateString('sv-SE'));
  const [year, month] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];

  await register(page, 'ほしぞら食品', '1000');
  await plan(page, '20', month);
  await tab(page, '優待を足す').click();
  await fill(page, { 優待の名前: '買い物券' });
  await page.getByRole('checkbox', { name: `${String(month)}月`, exact: true }).check();
  await page.getByLabel('何株以上で（1 人あたり）').fill('100');
  await page.getByLabel('1 回あたり何円分（円）').fill('3000');
  await pressReady(page, '保存する');
  await expect(section(page, '株主優待')).toContainText('約 3,000円分');

  await register(page, 'みどり銀行', '100');
  await plan(page, '90', month);
  await record(page, today, '120', '12345');
  // 手取りのない記録は、株数から計算する。今月と先月の予定の分とみなされないように、離れた月に入れる
  const apart = month >= 5 && month <= 8 ? 2 : 6;
  await record(page, `${String(year - 1)}-0${String(apart)}-10`, '55');
  for (let past = 1; past < month; past += 1) {
    const on = `${String(year)}-${String(past).padStart(2, '0')}-05`;
    if (process.env.MONTH_SHOTS) await record(page, on, '10', String(past * past * 3210));
  }
  // 記録のない、過ぎた月の予定。1 月には、過ぎた月がない
  if (month > 1) {
    await register(page, 'こもれび製菓', '100');
    await plan(page, '70', month - 1);
    if (process.env.MONTH_SHOTS && month > 4) {
      await register(page, 'あさひ製紙', '100');
      await plan(page, '65', month - 4);
    }
  }
  await sent(page);

  await tab(page, 'お金').click();
  await tab(page, '配当の予定').click();
  const monthly = section(page, '月ごと');
  const table = monthly.getByRole('table', { name: `${String(year)}年の月ごとの額（円）` });
  const row = (each: number) =>
    monthly.getByRole('row', { name: new RegExp(`^${String(each)}月`) }).getByRole('cell');
  await expect(row(month)).toHaveText(['12,345', '20,000', '3,000', '35,345']);
  await expect(page.locator('.month-bars [data-part]')).not.toHaveCount(0);
  await expect(monthly).toContainText('権利が決まる月');
  const assumed = monthly.getByText(/^予定の額で計算した \d 件を見る$/);
  await expect(assumed).toHaveCount(month > 1 ? 1 : 0);
  if (month > 1) {
    await expect(row(month - 1).first()).toHaveText(/^約 /);
    await expect(monthly).toContainText('実際の額を入れると、置き換わります');
    await assumed.click();
    await expect(
      monthly.getByRole('link', { name: `こもれび製菓 ${String(month - 1)}月` }),
    ).toContainText('約\u00a07,000円');
  }
  await look(page, 'this-year');

  // 優待を外すと、棒・合計・一覧のどれからも消える
  const benefits = monthly.getByRole('checkbox', { name: '優待も積む' });
  await expect(benefits).toBeChecked();
  await benefits.uncheck();
  await expect(row(month)).toHaveText(['12,345', '20,000', '32,345']);
  await expect(table.getByRole('columnheader', { name: '優待' })).toHaveCount(0);
  await expect(monthly.locator('[data-part=benefit]')).toHaveCount(0);
  await look(page, 'no-benefits');
  await page.reload();
  await expect(row(month)).toHaveText(['12,345', '20,000', '32,345']);
  await expect(benefits).not.toBeChecked();
  await benefits.check();

  const years = monthly.getByRole('combobox', { name: '見る年' });
  await expect(years.getByRole('option')).toHaveText(
    [year - 1, year, year + 1].map((each) => `${String(each)}年`),
  );
  await years.selectOption(String(year + 1));
  await expect(row(month)).toHaveText(['0', '29,000', '3,000', '32,000']);
  await look(page, 'next-year');
  await years.selectOption(String(year - 1));
  await expect(row(apart)).toHaveText(['約 5,500']);
  // 記録がなくても、去年の分は、予定の額で計算して残す
  await expect(row(month)).toHaveText(['約 29,000']);
  await expect(monthly).toContainText('計算した額が約\u00a05,500円入っています');
  await expect(benefits).toHaveCount(0);
  await look(page, 'last-year');

  // 隠すと、棒も一覧も出ない
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, 'お金').click();
  await tab(page, '配当の予定').click();
  await expect(page.locator('.totals')).toContainText('•••円');
  await expect(monthly).toHaveCount(0);
  await expect(page.getByRole('table')).toHaveCount(0);
  expect(errors).toEqual([]);
});
