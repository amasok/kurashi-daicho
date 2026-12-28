// 給油と燃費の画面 (docs/care.md の F-2)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import {
  button,
  exportedJson,
  fill,
  openDetails,
  pressReady,
  row,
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

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/**
 * どの幅でもはみ出さないことを確かめ、FUEL_SHOTS に置き場所を渡したときだけ、写真を撮る
 * @param open 幅を替えると閉じる枠を、幅ごとに開き直す
 */
async function look(page: Page, name: string, open?: () => Promise<void>): Promise<void> {
  const directory = process.env.FUEL_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await open?.();
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.list-pane, .detail-pane, .field, .field-pair, .figures > div, .entry-panel, .rows li, .button, .chips label',
        ),
      )
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(({ className }) => className),
    );
    expect(cut, `${name} ${String(width)}`).toEqual([]);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
}

const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const fuel = (page: Page) => section(page, '給油');
const summary = (page: Page) => fuel(page).locator('summary').last();
const records = (page: Page) => fuel(page).locator('.rows').first().getByRole('listitem');

async function openRecords(page: Page): Promise<void> {
  const details = fuel(page).locator('details').last();
  if ((await details.getAttribute('open')) === null) await summary(page).click();
}

async function register(page: Page, kind: string, fields: Record<string, string>): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, kind);
  if (Object.keys(fields).length > 1) await openDetails(page);
  await fill(page, fields);
  await pressReady(page, '保存する');
  await expect(title(page, fields['名前'] ?? '')).toBeVisible();
}

async function refuel(page: Page, fields: Record<string, string>, isFull = true): Promise<void> {
  await pressReady(page, '給油した');
  await fill(page, fields);
  if (!isFull) await page.getByRole('radio', { name: '途中まで' }).check();
  await pressReady(page, '記録する');
  await expect(page.getByText(/の給油を記録しました。/)).toBeFocused();
}

test('「給油した」で記録し、燃費と値段が出る。前より小さい距離は確かめ、1 件ずつ直して消せる', async ({
  page,
}) => {
  await signUp(page, 'e2e-341@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'あおぞら号' });
  await expect(fuel(page)).toContainText('記録すると、燃費と');
  await look(page, '01-empty');

  // 開くと今日の日付と満タンが入っていて、量だけで足りる
  await pressReady(page, '給油した');
  await expect(page.getByLabel('給油した日')).toHaveValue(await dayBefore(page, 0));
  await expect(page.getByRole('radio', { name: '満タン', exact: true })).toBeChecked();
  await expect(page.getByLabel('店')).toBeHidden();
  await button(page, '記録する').click();
  await expect(page.getByText(/入れた量は、「32.5」のように/)).toBeVisible();
  await expect(page.getByLabel('量（L）')).toBeFocused();
  await fill(page, { '量（L）': '30', 給油した日: await dayBefore(page, -1) });
  await button(page, '記録する').click();
  await expect(page.getByText('給油した日を、今日までの日付で入れてください。')).toBeVisible();
  await fill(page, {
    ...{ 給油した日: await dayBefore(page, 60), 払った額: '5100' },
    '走行距離（km）': '45000',
  });
  await pressReady(page, '記録する');
  await expect(page.getByText(/の給油を記録しました。/)).toBeFocused();
  await expect(fuel(page)).toContainText('あと 1 回、満タンの記録に走行距離を入れると');
  await expect(fuel(page)).toContainText('170円');
  await look(page, '02-one-more');

  await refuel(page, { 給油した日: await dayBefore(page, 40), '量（L）': '10' }, false);
  await expect(fuel(page)).toContainText('あと 1 回、満タンの記録に走行距離を入れると');
  await pressReady(page, '給油した');
  await fill(page, { 給油した日: await dayBefore(page, 30), '量（L）': '20' });
  await fill(page, { 払った額: '3400', '走行距離（km）': '4545' });
  await page.getByText('店とメモを残す').click();
  await fill(page, { 店: 'みどり石油', メモ: '旅行の前' });
  await button(page, '記録する').click();
  await expect(page.getByText(/45,000 km）と、つじつまが合いません/)).toBeVisible();
  await expect(page.getByLabel('走行距離（km）')).toBeFocused();
  await expect(button(page, 'このまま記録する')).toBeVisible();
  await fill(page, { '走行距離（km）': '45450' });
  await pressReady(page, '記録する');
  await expect(page.getByText(/の給油を記録しました。/)).toBeFocused();

  // 45,000 km から 45,450 km まで、10 L と 20 L。1 回は金額がないので、1 km あたりの額は出ない
  await expect(fuel(page)).toContainText('15.0 km/L');
  await expect(fuel(page)).toContainText('1 km あたりの額が出ます');
  await refuel(page, { '量（L）': '30', 払った額: '6000', '走行距離（km）': '45930' });
  await expect(fuel(page).locator('.figures')).toContainText('15.5 km/L');
  await expect(fuel(page).locator('.figures')).toContainText('直近は 16.0 km/L');
  await expect(fuel(page).locator('.figures')).toContainText('12.5円');
  await expect(fuel(page)).toContainText('値上がりしています');
  await expect(fuel(page)).toContainText('18% 高い');

  await openRecords(page);
  await expect(summary(page)).toHaveText('給油の記録 4 件を見る');
  await expect(records(page)).toHaveCount(4);
  await expect(records(page).nth(0)).toContainText('45,930 km');
  await expect(records(page).nth(2)).toContainText('満タンではない');
  await look(page, '03-detail', () => openRecords(page));

  await records(page).filter({ hasText: 'みどり石油' }).getByRole('link').click();
  await expect(page.getByLabel('メモ')).toHaveValue('旅行の前');
  await fill(page, { '走行距離（km）': '1' });
  await pressReady(page, '保存する');
  await expect(page.getByText(/つじつまが合いません/)).toBeVisible();
  await look(page, '04-record-asked');
  await fill(page, { '走行距離（km）': '45450', 払った額: '' });
  await page.getByRole('radio', { name: '途中まで' }).check();
  await pressReady(page, '保存する');
  await expect(fuel(page).locator('.figures')).toContainText('15.5 km/L');
  await expect(fuel(page)).not.toContainText('直近は');
  await openRecords(page);
  await records(page).filter({ hasText: 'みどり石油' }).getByRole('link').click();
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await openRecords(page);
  await expect(records(page)).toHaveCount(3);
  await sent(page);
  await page.reload();
  await expect(summary(page)).toHaveText('給油の記録 3 件を見る');
  expect(errors).toEqual([]);
});

test('「給油した」の枠は、どの幅でも収まる。店でも探せて、書き出しに入る。車のほかには出ない', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-342@example.com');
  await register(page, '家', { 名前: 'みなも荘' });
  await expect(fuel(page)).toHaveCount(0);
  await register(page, '車', { 名前: 'あおぞら号' });
  await refuel(page, {
    給油した日: await dayBefore(page, 9),
    '走行距離（km）': '45000',
    '量（L）': '30',
  });
  await look(page, '05-panel', async () => {
    if (await button(page, '給油した').isVisible()) await pressReady(page, '給油した');
    const more = page.locator('.entry-panel details');
    if ((await more.getAttribute('open')) === null) await more.locator('summary').click();
    await expect(page.getByLabel('店')).toBeVisible();
    await expect(page.getByText(/前の給油は .* です（45,000 km）。/)).toBeVisible();
  });
  await fill(page, { '量（L）': '31.25', 店: 'みどり石油' });
  await pressReady(page, '記録する');
  await refuel(page, { '量（L）': '5' });
  // 同じ文でも、もう一度伝える
  await refuel(page, { '量（L）': '6' });
  await sent(page);
  await tab(page, '一覧').click();
  await page.getByRole('searchbox').fill('ミドリ石油');
  await expect(row(page, 'あおぞら号')).toBeVisible();
  await page.goto('/settings/export');
  expect(await exportedJson(page, recoveryKey)).toContain('31.25');
});

test('30 回を超えた分は、年ごとの合計で見える。古い給油を足すと、合計に入ったと伝える', async ({
  page,
}) => {
  await signUp(page, 'e2e-343@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'あおぞら号' });
  for (let number = 0; number < 30; number += 1) {
    await refuel(page, {
      給油した日: await dayBefore(page, 300 - number * 10),
      ...{ '量（L）': '30', 払った額: '5100', '走行距離（km）': String(20_000 + number * 450) },
    });
  }
  await expect(summary(page)).toHaveText('給油の記録 30 件を見る');
  await refuel(page, {
    給油した日: '2019-03-01',
    ...{ '量（L）': '40', 払った額: '5200', '走行距離（km）': '9000' },
  });
  await expect(
    page.getByText('2019年の合計に入れました。1 回ずつの並びには出ません。'),
  ).toBeFocused();
  await expect(summary(page)).toHaveText('給油の記録 30 件を見る');
  await openRecords(page);
  const years = fuel(page).locator('.fuel-years').getByRole('listitem');
  await expect(years).toHaveText(/2019年1 回.40 L9,000 km5,200円/);
  await look(page, '06-years', () => openRecords(page));
  await sent(page);
  expect(errors).toEqual([]);
});

test('お金に「給油（実績）」が出て、合計には足さない。金額を隠すと、1 L と 1 km の額も出ない', async ({
  page,
}) => {
  await signUp(page, 'e2e-344@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'あおぞら号' });
  // 1 L の値段は 151 円、151 円、193 円。1 km あたりは 11.7 円
  for (const [days, price, odometer] of [
    [25, '4530', '45000'],
    [15, '4531', '45442'],
    [5, '5791', '45884'],
  ] as const) {
    await refuel(page, {
      給油した日: await dayBefore(page, days),
      ...{ '量（L）': '30', 払った額: price, '走行距離（km）': odometer },
    });
  }
  await sent(page);
  await expect(fuel(page)).toContainText('193円');
  await expect(fuel(page)).toContainText('11.7円');
  await expect(fuel(page)).toContainText('28% 高い');
  const detail = new URL(page.url()).pathname;
  await openRecords(page);
  const record = await records(page).first().getByRole('link').getAttribute('href');
  await tab(page, 'お金').click();
  await expect(page.locator('.totals dd')).toHaveText(['0円', '0円']);
  const spending = section(page, '給油（実績）');
  await expect(spending).toContainText('14,852円');
  await expect(spending).toContainText('には足していません');
  await look(page, '07-money');

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: '金額を隠す' }).click();
  for (const path of ['/money', detail, record ?? '']) {
    await page.goto(path);
    await expect(page.getByText('•••円').or(page.getByLabel('払った額')).first()).toBeVisible();
    if (path === detail) {
      await openRecords(page);
      await expect(fuel(page)).toContainText('値上がりしています');
      await expect(fuel(page)).toContainText('14.7 km/L');
    }
    const text = await page.evaluate(() => {
      const values = Array.from(document.querySelectorAll('input'), ({ value }) => value);
      return [document.body.innerText, ...values].join('\n').replaceAll(',', '');
    });
    for (const secret of ['4530', '4531', '5791', '14852', '151円', '193円', '11.7', '% 高い']) {
      expect(text, `${path} ${secret}`).not.toContain(secret);
    }
    if (path === detail) await look(page, '08-hidden', () => openRecords(page));
  }
  expect(errors).toEqual([]);
});

test('オフラインの「給油した」が、つながると送られる。2 つのタブで押しても 1 回分で、打ったものは残る', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-345@example.com');
  await register(page, '車', { 名前: 'あおぞら号' });
  await sent(page);
  const other = await context.newPage();
  await other.goto(new URL(page.url()).pathname);
  await pressReady(other, '給油した');
  await fill(other, { '量（L）': '30' });
  await context.setOffline(true);
  await refuel(page, { '量（L）': '30' });
  await expect(page.locator('.waiting').first()).toBeVisible();
  await expect(other.getByText('今日の分は、もう記録してあります。')).toBeVisible();
  await expect(other.getByText('給油の記録が変わりました。')).toBeVisible();
  await expect(other.getByLabel('量（L）')).toHaveValue('30');
  // 気付かずに押しても、1 度は止まる
  await pressReady(other, '記録する');
  await expect(other.getByText('別の給油なら、もう一度押してください。')).toBeVisible();
  await expect(summary(other)).toHaveText('給油の記録 1 件を見る');
  await button(other, 'やめる').click();
  // どちらのタブが送ってもよい
  const put = context.waitForEvent(
    'response',
    (response) => response.request().method() === 'PUT' && response.ok(),
  );
  await context.setOffline(false);
  await put;
  await sent(page);
  await page.reload();
  await expect(summary(page)).toHaveText('給油の記録 1 件を見る');
});
