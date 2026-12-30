// 配当を壊しにいく (docs/assets.md の A-3)。金額と数を隠すこと、見るだけ・手放したもの・金。中身は架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import { press, signUp } from './support/identity.ts';
import {
  button,
  fill,
  pressReady,
  secondDevice,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';
import { create, openKeys, type Person, person } from './support/shared.ts';

test.beforeEach(() => {
  // 登録と鍵の計算を挟む
  test.setTimeout(240_000);
});

const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();
const amounts = (page: Page) => page.getByLabel('1 株あたり（円、税を引く前）');

/** ほかの文と重ならない、数と額 */
const SECRETS = {
  quantity: '1357',
  cost: '2468',
  price: '3579',
  dividend: '47',
  received: '41414',
  weight: '987',
  bars: '7',
  goldCost: '4321',
};

async function stock(page: Page, name: string, vault?: string): Promise<string> {
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, '日本株');
  if (vault) await page.getByRole('radio', { name: `${vault}（共有）` }).check();
  await fill(page, {
    ...{ 名前: name, だれのもの: 'はると' },
    ...{ '数（株）': SECRETS.quantity, '買値（1 株、円）': SECRETS.cost },
  });
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  const detail = new URL(page.url()).pathname;
  await tab(page, '値段を入れる').click();
  await fill(page, { '1 株の値段（円）': SECRETS.price });
  await pressReady(page, '保存する');
  await tab(page, '配当を足す').click();
  await choose(page, '1 回');
  await amounts(page).fill(SECRETS.dividend);
  await page.getByLabel('いつまで持つ', { exact: true }).fill('3/31');
  await page.getByLabel('入るころ').selectOption('6');
  await pressReady(page, '保存する');
  await expect(section(page, '配当')).toContainText('6月ごろ');
  await tab(page, '配当を足す').click();
  await amounts(page).fill(SECRETS.dividend);
  await fill(page, { '手取りの合計（円、なくてもよい）': SECRETS.received });
  await pressReady(page, '保存する');
  await expect(section(page, '配当')).toContainText('手取り');
  return detail;
}

async function gold(page: Page, name: string): Promise<string> {
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, '金');
  await fill(page, { 名前: name });
  await fill(page, {
    ...{ '1 本の重さ（g）': SECRETS.weight, 本数: SECRETS.bars },
    '買値（1 g、円）': SECRETS.goldCost,
  });
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  return new URL(page.url()).pathname;
}

/** 見える文・aria-label・選択肢・欄の中身のどこにも、隠した数と額がないこと */
async function nothingShown(page: Page, where: string): Promise<void> {
  await expect(page.getByRole('main')).toBeVisible();
  const text = await page.evaluate(() => {
    const main = document.querySelector('main');
    if (!main) return '';
    const attributes = [...main.querySelectorAll('*')].flatMap((element) =>
      ['aria-label', 'title', 'alt', 'placeholder', 'aria-valuetext'].map(
        (name) => element.getAttribute(name) ?? '',
      ),
    );
    const values = [...main.querySelectorAll('input, textarea, option')].map((element) =>
      element instanceof HTMLOptionElement
        ? element.text
        : (element as HTMLInputElement).type === 'date'
          ? ''
          : (element as HTMLInputElement).value,
    );
    return (
      [main.innerText, ...attributes, ...values]
        .join('\n')
        .replaceAll(',', '')
        // 「1 株の値段」「1 g」「1 本の重さ」は、単位の名前
        .replace(/(?<!\d)1 (株|g|本)/g, '')
    );
  });
  // 合計 (1357 株 × 47 円など) も出さない
  expect(text, where).not.toMatch(
    /1357|2468|3579|41414|987|4321|63779|6909|4856|3349|\d ?円|\d ?株|\d ?本|\d ?k?g(?![a-z])/,
  );
}

test('金額を隠すと、配当の画面・直す画面・精錬分割・変更の重なりのどこにも、数と額が出ない', async ({
  browser,
  context,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { recoveryKey, code } = await signUp(page, 'e2e-217@example.com');
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  const detail = await stock(page, 'ほしぞら自動車');
  const record = await section(page, '配当')
    .getByRole('link', { name: /入った/ })
    .getAttribute('href');
  const lot = await page.getByRole('link', { name: /の分.*を直す/ }).getAttribute('href');
  const metal = await gold(page, '金地金');
  const bar = await page.getByRole('link', { name: /）を直す$/ }).getAttribute('href');
  await sent(page);

  const otherContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const other = await secondDevice(otherContext, 'e2e-217@example.com', code, recoveryKey);
  await expect(other.getByRole('link', { name: /ほしぞら自動車/ })).toBeVisible();

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await expect(page.getByRole('switch', { name: /金額を隠す/ })).toBeChecked();

  const visit = async (path: string, ready: () => Promise<void>) => {
    await page.goto(path);
    await ready();
    await nothingShown(page, path);
  };
  const shown = (name: string) => async () => {
    await expect(title(page, name)).toBeVisible();
  };
  await visit(detail, shown('ほしぞら自動車'));
  await visit('/money', async () => {
    await expect(section(page, '次の配当')).toBeVisible();
  });
  await visit('/money/dividends', async () => {
    await expect(section(page, '入る予定')).toBeVisible();
  });
  await visit('/money/yields', async () => {
    await expect(page.getByRole('table')).toBeVisible();
  });
  await visit('/money/high-dividends', async () => {
    await expect(page.getByRole('checkbox', { name: /ほしぞら自動車/ })).toBeVisible();
  });
  const saving = async () => {
    await expect(button(page, '保存する')).toBeVisible();
  };
  for (const path of [
    lot ?? '',
    record ?? '',
    `${detail}/dividends/new`,
    `${detail}/dividends/plan`,
  ]) {
    await visit(path, saving);
  }
  await visit(metal, shown('金地金'));
  await visit(bar ?? '', saving);
  await visit(`${metal}/split`, saving);
  await fill(page, { 分割した日: '2026-09-03', 分割する本数: '1', 本数: '1' });
  await page.getByLabel('1 本の重さ（g）', { exact: true }).fill('5000');
  await page.getByLabel('分割した日').focus();
  await nothingShown(page, '分割の入力中');
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').first()).toBeVisible();
  await page.getByLabel('分割した日').focus();
  await nothingShown(page, '分割の間違い');

  // 2 台で、同じ予定・同じ入った額・同じ持ち分を直して、重ねる
  await page.goto(detail);
  await expect(title(page, 'ほしぞら自動車')).toBeVisible();
  await sent(page);
  const edit = async (device: Page, amount: string, quantity: string) => {
    await device
      .locator(`a[href="${lot ?? ''}"]`)
      .first()
      .click();
    await device.getByLabel('数（株）').focus();
    await device.getByLabel('数（株）').fill(quantity);
    await pressReady(device, '保存する');
    await section(device, '配当')
      .getByRole('link', { name: /ごろ 入る予定/ })
      .click();
    await amounts(device).focus();
    await amounts(device).fill(amount);
    await pressReady(device, '保存する');
    await section(device, '配当')
      .getByRole('link', { name: /日 入った/ })
      .click();
    await amounts(device).focus();
    await amounts(device).fill(amount);
    await pressReady(device, '保存する');
    await expect(section(device, '配当')).toBeVisible();
  };
  await context.setOffline(true);
  await edit(page, '53', '2468');
  await other.getByRole('link', { name: /ほしぞら自動車/ }).click();
  await edit(other, '59', '3579');
  await sent(other);
  await context.setOffline(false);
  await expect(page.getByText(/確かめてほしい変更が/).first()).toBeVisible({ timeout: 30_000 });
  await page.goto(`${detail}/overlap`);
  await expect(button(page, 'これを残す')).toBeVisible();
  const count = Number(/(\d+) つのうち/.exec(await page.getByRole('main').innerText())?.[1] ?? '1');
  expect(count).toBe(3);
  // 見るまでは隠れる。「選ぶ間だけ金額を見る」は、最後の 1 つを選ぶまで続く
  await nothingShown(page, '重なり');
  await press(page, '選ぶ間だけ金額を見る');
  for (let turn = 1; turn <= count; turn += 1) {
    await expect(page.getByText(`${String(count)} つのうち ${String(turn)} つ目`)).toBeVisible();
    await press(page, 'これを残す');
  }
  await expect(title(page, 'ほしぞら自動車')).toBeVisible();
  expect(errors).toEqual([]);
  await otherContext.close();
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

/** 直せる道がないこと。URL で開いても、保存できない */
async function cannotWrite(page: Page, detail: string, parts: readonly string[]): Promise<void> {
  for (const part of parts) {
    await page.goto(`${detail}/dividends/${part}`);
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expect(button(page, '保存する'), part).toHaveCount(0);
    await expect(button(page, '配当の予定をすべて消す'), part).toHaveCount(0);
    await expect(button(page, 'この記録を消す'), part).toHaveCount(0);
  }
}

test('見るだけの保管庫・手放したもの・金では、配当を足す道が出ない。URL で開いても直せない', async ({
  browser,
}: {
  browser: Browser;
}) => {
  const aoi = await person(browser, 'e2e-218@example.com');
  const sora = await person(browser, 'e2e-219@example.com');
  await create(aoi, SHARED);
  await admit(aoi, sora);
  await aoi.page.goto('/');
  const detail = await stock(aoi.page, '共有の株', SHARED);
  const record = await section(aoi.page, '配当')
    .getByRole('link', { name: /入った/ })
    .getAttribute('href');
  const recordId = record?.split('/').at(-1) ?? '';
  await section(aoi.page, '配当')
    .getByRole('checkbox', { name: '高配当の銘柄として数える' })
    .check();
  await sent(aoi.page);

  const { page } = sora;
  await page.goto('/');
  await page.goto(detail);
  await expect(section(page, '配当')).toContainText('高配当の銘柄として数えています');
  await expect(tab(page, '配当を足す')).toHaveCount(0);
  await expect(section(page, '配当').getByRole('link')).toHaveCount(0);
  await expect(section(page, '配当').getByRole('checkbox')).toHaveCount(0);
  await page.goto('/money/high-dividends');
  await expect(page.getByText('選べる株・ETF・投資信託は、まだありません。')).toBeVisible();
  await cannotWrite(page, detail, ['new', 'plan', recordId]);

  // 金には、配当の節がなく、URL で開いても入れられない
  await aoi.page.goto('/');
  const metal = await gold(aoi.page, '金地金');
  await expect(section(aoi.page, '配当')).toHaveCount(0);
  await aoi.page.goto(`${metal}/dividends/new`);
  await expect(aoi.page.getByText('配当は、株・ETF・投資信託に入れられます')).toBeVisible();
  await cannotWrite(aoi.page, metal, ['new', 'plan']);

  // 手放すと、予定も足す道も出ない。入った額は残る
  await aoi.page.goto(detail);
  await pressReady(aoi.page, '手放した');
  await pressReady(aoi.page, '手放したものに移す');
  await expect(aoi.page.getByText('手放したものに移しました。')).toBeVisible();
  const dividends = section(aoi.page, '配当');
  await expect(dividends).toContainText('手取り');
  await expect(dividends).not.toContainText('入る予定');
  await expect(tab(aoi.page, '配当を足す')).toHaveCount(0);
  await expect(dividends.getByRole('link')).toHaveCount(0);
  await expect(dividends.getByRole('checkbox')).toHaveCount(0);
  await aoi.page.goto('/money/high-dividends');
  await expect(aoi.page.getByText('選べる株・ETF・投資信託は、まだありません。')).toBeVisible();
  await aoi.page.goto('/money/dividends');
  await expect(aoi.page.getByText('配当の予定は、まだありません。')).toBeVisible();

  for (const each of [aoi, sora]) {
    expect(each.errors).toEqual([]);
    await each.page.context().close();
  }
});
