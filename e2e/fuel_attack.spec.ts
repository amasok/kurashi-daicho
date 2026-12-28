// 給油の画面を壊しにいく (docs/care.md の「給油」「画面」)。中身は架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import { press, signUp } from './support/identity.ts';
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
import { create, openKeys, type Person, person } from './support/shared.ts';

test.beforeEach(async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const fuel = (page: Page) => section(page, '給油');
const summary = (page: Page) => fuel(page).locator('summary').last();
const records = (page: Page) => fuel(page).locator('.rows').first().getByRole('listitem');
const recorded = (page: Page) => page.getByText(/の給油を記録しました。/);
const gone = 'この記録は見つかりません';
const folded = 'この給油は、年ごとの合計に入ったので、もう直せません';

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('ERR_INTERNET_DISCONNECTED')) {
      errors.push(message.text());
    }
  });
  return errors;
}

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
  await expect(title(page, fields['名前'] ?? fields['製品の名前'] ?? '')).toBeVisible();
}

async function refuel(page: Page, fields: Record<string, string>): Promise<void> {
  await pressReady(page, '給油した');
  await fill(page, fields);
  await pressReady(page, '記録する');
  await expect(page.locator('.entry-panel')).toHaveCount(0);
}

async function open(page: Page, path: string): Promise<Page> {
  const other = await page.context().newPage();
  await other.setViewportSize({ width: 390, height: 844 });
  await other.goto(path);
  return other;
}

const hrefOf = async (page: Page, index: number): Promise<string> => {
  await openRecords(page);
  return (await records(page).nth(index).getByRole('link').getAttribute('href')) ?? '';
};

test('連打と 2 つのタブは 1 回分。直している間の、直し・削除・年ごとの合計が、開いた画面に出る', async ({
  page,
}) => {
  await signUp(page, 'e2e-346@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'あおぞら号' });
  await pressReady(page, '給油した');
  await fill(page, { '量（L）': '30', 給油した日: await dayBefore(page, 100) });
  await button(page, '記録する').dblclick();
  await expect(recorded(page)).toBeFocused();
  await expect(summary(page)).toHaveText('給油の記録 1 件を見る');
  await sent(page);
  const detail = new URL(page.url()).pathname;
  const other = await open(page, detail);
  errors.push(...watchErrors(other));

  // 両方で開いて、同時に押す。ほかで記録されたと知らせる前に押した分は、1 回分
  for (const each of [page, other]) {
    await pressReady(each, '給油した');
    await fill(each, { '量（L）': '20' });
    // 押した時に、知らせが出ていたかを覚える
    await each.evaluate(() => {
      document.addEventListener(
        'submit',
        () => {
          document.body.dataset['told'] = String(
            document.body.textContent.includes('給油の記録が変わりました'),
          );
        },
        { capture: true },
      );
    });
  }
  await Promise.all([
    button(page, '記録する').click(),
    button(other, '記録する')
      .click({ timeout: 3000 })
      .catch(() => undefined),
  ]);
  await expect(
    recorded(page)
      .or(page.getByRole('alert').filter({ hasText: '変わ' }))
      .first(),
  ).toBeVisible();
  await sent(page);
  await sent(other);
  const told = await Promise.all(
    [page, other].map((each) => each.evaluate(() => document.body.dataset['told'] === 'true')),
  );
  const count = told.includes(true) ? 3 : 2;
  await page.reload();
  await expect(summary(page)).toHaveText(`給油の記録 ${String(count)} 件を見る`);
  await other.reload();
  await expect(summary(other)).toHaveText(`給油の記録 ${String(count)} 件を見る`);

  // 直す画面を開いている間に、ほかで直され、消される
  const link = await hrefOf(page, 0);
  const editing = await open(page, link);
  await editing.getByLabel('メモ').fill('打ちかけ');
  await page.goto(link);
  await fill(page, { '量（L）': '21' });
  await pressReady(page, '保存する');
  await expect(fuel(page)).toBeVisible();
  await expect(editing.getByText('ほかの画面か端末で変わっていました。')).toBeVisible();
  await expect(editing.getByLabel('量（L）')).toHaveValue('21');
  await page.goto(link);
  await button(page, 'この記録を消す').click();
  await button(page, '消す').dblclick();
  await expect(summary(page)).toHaveText(`給油の記録 ${String(count - 1)} 件を見る`);
  await expect(title(editing, gone)).toBeVisible();

  // 30 件まで足して、いちばん古い 1 件を直している間に、もう 1 件足される
  for (let number = 0; number < 31 - count; number += 1) {
    await refuel(page, { 給油した日: await dayBefore(page, 90 - number), '量（L）': '10' });
  }
  await expect(summary(page)).toHaveText('給油の記録 30 件を見る');
  await sent(page);
  const oldest = await hrefOf(page, 29);
  await editing.goto(oldest);
  await expect(title(editing, '給油の記録')).toBeVisible();
  await editing.getByLabel('メモ').fill('打ちかけ');
  await refuel(page, { '量（L）': '11' });
  await expect(title(editing, folded)).toBeVisible();
  await editing.reload();
  await expect(title(editing, folded)).toBeVisible();
  await expect(summary(page)).toHaveText('給油の記録 30 件を見る');
  await sent(page);
  await page.reload();
  await openRecords(page);
  await expect(fuel(page).locator('.fuel-years').getByRole('listitem')).toContainText('1 回');
  expect(errors).toEqual([]);
});

/** 画面の文字・属性・欄の値。記録の ID は、数字が偶然重なるので外す */
const everything = (page: Page) =>
  page.evaluate(() => {
    const values = Array.from(
      document.querySelectorAll('input, textarea'),
      (element) => (element as HTMLInputElement).value,
    );
    return [document.title, document.body.outerHTML, ...values]
      .join('\n')
      .replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}|\b[0-9a-f]{12}\b|:r[0-9a-z]+:/g, '')
      .replaceAll(',', '');
  });

async function noAmounts(page: Page, where: string): Promise<void> {
  const text = await everything(page);
  expect(text, where).not.toMatch(/7351|6123|9001|22475|\d円|% 高い|％/);
}

async function hideAmounts(page: Page): Promise<void> {
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: '金額を隠す' }).click();
  await expect(page.getByRole('switch', { name: '金額を隠す' })).toBeChecked();
}

test('金額を隠すと、詳細・給油の枠・1 件の画面・確かめの文・お金・期限・検索のどこの属性にも出ない', async ({
  page,
}) => {
  await signUp(page, 'e2e-347@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'あおぞら号' });
  for (const [days, price, odometer] of [
    [25, '7351', '45000'],
    [15, '6123', '45442'],
    [5, '9001', '45884'],
  ] as const) {
    await refuel(page, {
      給油した日: await dayBefore(page, days),
      ...{ '量（L）': '30', 払った額: price, '走行距離（km）': odometer },
    });
  }
  await expect(fuel(page)).toContainText('値上がりしています');
  await sent(page);
  const detail = new URL(page.url()).pathname;
  const link = await hrefOf(page, 1);
  await hideAmounts(page);

  await page.goto(detail);
  await openRecords(page);
  await expect(fuel(page)).toContainText('値上がりしています');
  await noAmounts(page, '詳細');

  await pressReady(page, '給油した');
  await fill(page, { '量（L）': '30', '走行距離（km）': '1' });
  await button(page, '記録する').click();
  await expect(page.getByText(/つじつまが合いません/)).toBeVisible();
  await noAmounts(page, '確かめ');
  await button(page, 'やめる').click();

  await page.goto(link);
  await expect(page.getByLabel('払った額')).toHaveValue('•••円');
  await noAmounts(page, '1 件');
  await button(page, 'この記録を消す').click();
  await noAmounts(page, '消す確かめ');

  await page.goto('/money');
  await expect(section(page, '給油（実績）')).toContainText('•••円');
  expect(await section(page, '給油（実績）').innerHTML()).not.toMatch(/\d円|22,?475/);
  await page.goto('/');
  await expect(tab(page, '一覧')).toBeVisible();
  await noAmounts(page, '期限');
  await tab(page, '一覧').click();
  await page.getByRole('searchbox').fill('あおぞら');
  await noAmounts(page, '検索');
  expect(errors).toEqual([]);
});

const SHARED = '架空の山小屋';

async function admit(owner: Person, guest: Person): Promise<void> {
  const openVault = async (page: Page) => {
    await page.goto('/settings');
    await page.getByRole('link', { name: new RegExp(`^${SHARED} `) }).click();
    await expect(title(page, `${SHARED}の保管庫`)).toBeVisible();
  };
  await openVault(owner.page);
  await press(owner.page, '人を招く');
  await owner.page.getByRole('radio', { name: '見るだけ' }).check();
  await press(owner.page, 'リンクを作る');
  await openKeys(owner);
  const link = await owner.page.getByLabel('招待のリンク', { exact: true }).inputValue();
  await press(owner.page, '渡しました');
  await guest.page.goto(link);
  await guest.page.getByLabel('あなたの名前').fill('そら');
  await press(guest.page, '参加を申し込む');
  await openKeys(guest);
  await expect(guest.page.getByText('参加を申し込みました')).toBeVisible();
  await openVault(owner.page);
  await press(owner.page, '申し込みを見る');
  await openKeys(owner);
  await press(owner.page, '参加を認める');
  await expect(owner.page.getByText('参加を認めました')).toBeVisible();
}

test('「見るだけ」の保管庫の車には、「給油した」も直す道も出ず、URL で開いても直せない', async ({
  browser,
}: {
  browser: Browser;
}) => {
  const aoi = await person(browser, 'e2e-348@example.com');
  const sora = await person(browser, 'e2e-349@example.com');
  await create(aoi, SHARED);
  await admit(aoi, sora);
  await aoi.page.goto('/');
  await tab(aoi.page, '一覧').click();
  await startNew(aoi.page, '車');
  await fill(aoi.page, { 名前: '共有の車' });
  await aoi.page.getByRole('radio', { name: `${SHARED}（共有）` }).check();
  await pressReady(aoi.page, '保存する');
  await expect(title(aoi.page, '共有の車')).toBeVisible();
  await refuel(aoi.page, { '量（L）': '30', 払った額: '5100' });
  await sent(aoi.page);
  const detail = new URL(aoi.page.url()).pathname;
  const link = await hrefOf(aoi.page, 0);

  const { page } = sora;
  await page.goto('/');
  await page.goto(detail);
  await expect(summary(page)).toHaveText('給油の記録 1 件を見る');
  await openRecords(page);
  await expect(button(page, '給油した')).toHaveCount(0);
  await expect(fuel(page).getByRole('link')).toHaveCount(0);
  await expect(fuel(page)).not.toContainText('あと ');
  await page.goto(link);
  await expect(title(page, 'ここでは直せません')).toBeVisible();
  await expect(button(page, '保存する')).toHaveCount(0);
  for (const each of [aoi, sora]) {
    expect(each.errors).toEqual([]);
    await each.page.context().close();
  }
});

test('オフラインで直して消せる。手放した車・消した車・車でない種類・ない ID の URL', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-350@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'ゆうやけ号' });
  await refuel(page, { 給油した日: await dayBefore(page, 9), '量（L）': '９９９' });
  await pressReady(page, '給油した');
  await fill(page, { '量（L）': '999.001' });
  await button(page, '記録する').click();
  await expect(page.getByText(/999 までの数字で入れてください。/)).toBeVisible();
  await fill(page, { '量（L）': '0.001', 払った額: '0' });
  await page.getByText('店とメモを残す').click();
  // 長すぎる文は、欄が受け付けない
  await fill(page, { 店: 'あ'.repeat(41) });
  await expect(page.getByLabel('店')).toHaveValue('あ'.repeat(40));
  await fill(page, { 店: '<img src=x onerror=alert(1)>' });
  await pressReady(page, '記録する');
  await expect(recorded(page)).toBeFocused();
  await openRecords(page);
  await expect(records(page).first()).toContainText('<img src=x onerror=alert(1)>');
  await expect(fuel(page).locator('img')).toHaveCount(0);
  await sent(page);
  const detail = new URL(page.url()).pathname;
  const link = await hrefOf(page, 1);

  await context.setOffline(true);
  await page.goto(detail).catch(() => undefined);
  await context.setOffline(false);
  await page.goto(detail);
  await openRecords(page);
  await context.setOffline(true);
  await records(page).nth(1).getByRole('link').click();
  await fill(page, { '量（L）': '45' });
  await pressReady(page, '保存する');
  await openRecords(page);
  await expect(records(page).nth(1)).toContainText('45 L');
  await records(page).first().getByRole('link').click();
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await expect(summary(page)).toHaveText('給油の記録 1 件を見る');
  await context.setOffline(false);
  await sent(page);
  await page.reload();
  await expect(summary(page)).toHaveText('給油の記録 1 件を見る');
  await openRecords(page);
  await expect(records(page).first()).toContainText('45 L');

  for (const path of [`${detail}/fuel/000000000000`, `${detail}/fuel/${'0'.repeat(36)}`]) {
    await page.goto(path);
    await expect(title(page, gone), path).toBeVisible();
  }
  await page.goto(`${detail}/fuel/new`);
  await expect(button(page, '保存する')).toHaveCount(0);
  await page.goto(`/products/00000000-0000-4000-8000-000000000000/fuel/000000000000`);
  await expect(page.getByRole('heading').first()).toBeVisible();
  await expect(button(page, '保存する')).toHaveCount(0);

  await page.goto(detail);
  await pressReady(page, '手放した');
  await pressReady(page, '手放したものに移す');
  await expect(page.getByText('手放したものです。')).toBeVisible();
  await expect(button(page, '給油した')).toHaveCount(0);
  await openRecords(page);
  await expect(fuel(page).getByRole('link')).toHaveCount(0);
  await expect(fuel(page)).not.toContainText('あと ');
  await sent(page);
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await expect(page.getByText('を消しました')).toBeVisible();
  await sent(page);
  await page.goto(link);
  await expect(page.getByRole('heading').first()).toBeVisible();
  await expect(button(page, '保存する')).toHaveCount(0);
  await expect(button(page, 'この記録を消す')).toHaveCount(0);

  await register(page, '製品', { 製品の名前: '架空の掃除機' });
  await expect(fuel(page)).toHaveCount(0);
  await page.goto(`${new URL(page.url()).pathname}/fuel/000000000000`);
  await expect(title(page, gone)).toBeVisible();
  expect(errors).toEqual([]);
});
