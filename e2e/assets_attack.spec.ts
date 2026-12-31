// 「お金」の資産のまとめを壊しにいく (docs/assets.md の A-2)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { enterByEmail, fits, signUp, unlockWithRecoveryKey } from './support/identity.ts';
import {
  button,
  fill,
  heldOnDevice,
  PRODUCTS,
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

/** 空白のない長い名前と、HTML に見える名前 */
const LONG = 'W'.repeat(40);
const MARKUP = '<img src=x onerror=alert(1)>';

const band = (page: Page) => page.locator('.totals');
const holder = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

async function addAsset(page: Page, fields: Record<string, string>, vault?: string): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  if (vault) await page.getByLabel(vault).check();
  const { だれのもの: name, ...others } = fields;
  const other = page.getByRole('radio', { name: 'ほかの人', exact: true });
  if (name !== undefined && (await other.count()) > 0) {
    await other.check();
    await fill(page, { ほかの人の名前: name });
  } else if (name !== undefined) await fill(page, { だれのもの: name });
  await fill(page, others);
  await pressReady(page, '保存する');
  await expect(title(page, fields['名前'] ?? '')).toBeVisible();
}

async function addPrice(page: Page, price: string): Promise<void> {
  await tab(page, '値段を入れる').click();
  await fill(page, { '1 株の値段（円）': price });
  await pressReady(page, '保存する');
  await expect(tab(page, '値段を入れる')).toBeVisible();
}

/** どの幅でも、長い名前が、枠からはみ出さない */
async function inside(page: Page): Promise<void> {
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.list-pane, .totals, .totals dt, .totals dd, .items a, .asset-groups li, .breakdown-row, .holder-filter, .holder-filter label',
        ),
      )
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(({ tagName, className }) => `${tagName}.${className}`),
    );
    expect(cut, String(width)).toEqual([]);
  }
}

test('保管庫と人の両方で絞る。選んだ名前は、端末にも通信にも平文で出ない', async ({ page }) => {
  const bodies: string[] = [];
  page.on('request', (request) => {
    bodies.push(`${request.url()} ${request.postData() ?? ''}`);
  });
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  const { recoveryKey } = await signUp(page, 'e2e-335@example.com');
  await tab(page, '設定').click();
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await fill(page, { 保管庫の名前: 'みどり家', あなたの名前: 'あおい' });
  await button(page, '作る').click();
  await button(page, '復旧キーで開く').click();
  await fill(page, { 復旧キー: recoveryKey });
  await button(page, '開く').click();
  await expect(page.getByText('みどり家').first()).toBeVisible();

  await addAsset(
    page,
    {
      ...{ 名前: 'ほしぞら自動車', だれのもの: MARKUP, 証券口座: LONG, セクター: LONG },
      ...{ '数（株）': '100', '買値（1 株、円）': '1000' },
    },
    '自分（あなただけ）',
  );
  await addPrice(page, '2000');
  await addAsset(
    page,
    { 名前: 'みなと電機', だれのもの: LONG, '数（株）': '3' },
    'みどり家（共有）',
  );
  await addPrice(page, '500');
  await sent(page);

  await tab(page, 'お金').click();
  await button(page, 'すべて').click();
  await expect(band(page)).toContainText('201,500円');
  await holder(page, MARKUP).check();
  await expect(band(page)).toContainText('200,000円');

  // 絞った保管庫に、選んだ人の分がなければ、ほかの人の分に替えない
  await button(page, 'みどり家').click();
  await expect(page.getByText('選んだ人の分は、ここにはありません。')).toBeVisible();
  await expect(band(page)).toHaveCount(0);
  await expect(section(page, '内訳')).toHaveCount(0);
  await expect(holder(page, MARKUP)).toBeChecked();
  await expect(holder(page, LONG)).not.toBeChecked();
  await holder(page, LONG).check();
  await expect(band(page)).toContainText('1,500円');
  await expect(band(page)).not.toContainText('200,000円');
  await expect(section(page, '持っているもの').getByRole('listitem')).toHaveCount(1);
  await button(page, 'すべて').click();
  await expect(band(page)).toContainText('201,500円');
  for (const way of ['人', '口座', 'セクター']) {
    await button(page, way).click();
    await expect(section(page, '内訳').getByRole('listitem').first()).toBeVisible();
  }
  await expect(page.locator('img[src="x"]')).toHaveCount(0);

  // 端末には、暗号文だけがある
  await expect.poll(async () => (await heldOnDevice(page)).text).toContain('"holders":{');
  const held = (await heldOnDevice(page)).text;
  const stored = await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), history.state]),
  );
  for (const name of [LONG, 'onerror']) {
    expect(held).not.toContain(name);
    expect(stored).not.toContain(name);
    expect(bodies.join('\n')).not.toContain(name);
    expect(bodies.join('\n')).not.toContain(encodeURIComponent(name === LONG ? LONG : MARKUP));
  }
  await page.reload();
  await expect(holder(page, MARKUP)).toBeChecked();
  await expect(holder(page, LONG)).toBeChecked();

  // 金額を隠すと、どの分け方でも、割合も棒も額も出ない
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, 'お金').click();
  await expect(band(page)).toContainText('•••円');
  for (const way of ['種類', '人', '口座', 'NISA', '地域', 'セクター']) {
    await button(page, way).click();
    await expect(page.locator('.meter, .share')).toHaveCount(0);
    // 税率は、だれでも同じ
    await expect(page.locator('.list')).not.toContainText(/\d円|(?<!20\.315)%/);
  }
  const markup = await page.locator('.list').innerHTML();
  expect(markup).not.toMatch(/width:|(?<!20\.315)%|200,000|100,000/);
  expect(dialogs).toEqual([]);
});

test('受け取り終わる前は、途中の合計も内訳も、だれの分も出さない', async ({ page, browser }) => {
  const { recoveryKey, code } = await signUp(page, 'e2e-336@example.com');
  await addAsset(page, { 名前: 'ほしぞら自動車', だれのもの: 'はると', '数（株）': '1' });
  await addPrice(page, '2650');
  await addAsset(page, { 名前: 'みどり銀行', だれのもの: 'みお', '数（株）': '1' });
  await addPrice(page, '1900');
  await sent(page);

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const second = await context.newPage();
  const released = Promise.withResolvers<undefined>();
  let lists = 0;
  // 1 回目の答えに「続きがある」と付け、続きは止めておく
  await second.route(PRODUCTS, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    lists += 1;
    if (lists === 1) {
      const response = await route.fetch();
      const json = (await response.json()) as object;
      return route.fulfill({ response, json: { ...json, more: true } });
    }
    await released.promise;
    return route.continue();
  });
  await second.goto('/');
  await enterByEmail(second, 'e2e-336@example.com', code);
  await unlockWithRecoveryKey(second, recoveryKey);
  await tab(second, 'お金').click();
  await expect(section(second, '持っているもの').getByRole('listitem')).toHaveCount(2);
  await expect.poll(() => lists).toBeGreaterThan(1);
  await expect(band(second)).toHaveCount(0);
  await expect(section(second, '内訳')).toHaveCount(0);
  await expect(second.getByRole('group', { name: 'だれの分' })).toHaveCount(0);
  await expect(second.getByText(/いちばん古い値段は/)).toHaveCount(0);

  released.resolve(undefined);
  await expect(band(second)).toContainText('4,550円');
  await expect(second.getByRole('group', { name: 'だれの分' })).toBeVisible();
  await context.close();
});

test('値段は 18 時間の手前では出さず、時計が戻っても入れ直せる。直接開いても戻れる', async ({
  page,
}) => {
  const start = Date.now();
  await page.clock.install({ time: start });
  await signUp(page, 'e2e-337@example.com');
  await addAsset(page, { 名前: 'ほしぞら自動車', '数（株）': '1' });
  await addPrice(page, '2650');
  await sent(page);
  await tab(page, 'お金').click();
  const link = page.getByRole('link', { name: /値段の更新が要るもの 1 件/ });
  await page.clock.fastForward('17:55:00');
  await expect(band(page)).toContainText('2,650円');
  await expect(link).toHaveCount(0);
  await page.clock.fastForward('10:00');
  await expect(link).toBeVisible();

  // 2 日前に戻した端末では、先の時刻で確かめたことになるので、入れ直してもらう
  await page.clock.setSystemTime(start - 2 * 864e5);
  await page.clock.fastForward('01:00');
  await expect(link).toBeVisible();

  // 読み直さず、直接その URL を開く
  await page.clock.setSystemTime(start + 3 * 864e5);
  await page.goto('/money/update');
  await expect(title(page, '資産の更新')).toBeVisible();
  const rows = section(page, '値段の更新が要るもの').getByRole('listitem');
  await expect(rows).toHaveCount(1);
  await rows.getByRole('link').click();
  // 同じ値段でも、入れ直せば確かめたことになる
  await fill(page, { '1 株の値段（円）': '2650' });
  await pressReady(page, '保存する');
  await expect(page.getByText('更新が要るものは、ありません。')).toBeVisible();
  await button(page, '戻る').click();
  await expect(title(page, 'お金')).toBeVisible();

  await page.goto('/products/new/asset');
  await expect(title(page, '資産を登録')).toBeVisible();
  await button(page, '戻る').click();
  await expect(title(page, '資産を登録')).toHaveCount(0);
});

test('覚えない端末では、選んだ名前を端末に置かない', async ({ page }) => {
  await signUp(page, 'e2e-338@example.com', { remember: false });
  await addAsset(page, { 名前: 'ほしぞら自動車', だれのもの: 'はると', '数（株）': '1' });
  await addAsset(page, { 名前: 'みどり銀行', だれのもの: 'みお', '数（株）': '1' });
  await sent(page);
  await tab(page, 'お金').click();
  await holder(page, 'みお').check();
  await expect(section(page, '持っているもの').getByRole('listitem')).toHaveCount(1);
  expect(await heldOnDevice(page)).toMatchObject({ vaults: 0, products: 0, unsent: 0 });
});

test('空白のない長い名前を選んでも、どの幅でもはみ出さない', async ({ page }) => {
  await signUp(page, 'e2e-200@example.com');
  await addAsset(page, {
    ...{ 名前: 'ほしぞら自動車', だれのもの: LONG, 証券口座: LONG, セクター: LONG },
    '数（株）': '100',
  });
  await addPrice(page, '2000');
  await addAsset(page, { 名前: 'みどり銀行', だれのもの: 'みお', '数（株）': '1' });
  await sent(page);
  await tab(page, 'お金').click();
  // まず「みんな」で、内訳と一覧
  for (const way of ['人', '口座', 'セクター']) {
    await button(page, way).click();
    await inside(page);
  }
  // 合計の見出しに、名前が入る
  await holder(page, LONG).check();
  await expect(band(page)).toContainText('200,000円');
  await inside(page);
});
