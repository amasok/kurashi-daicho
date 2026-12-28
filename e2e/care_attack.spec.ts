// メンテと車両情報の画面を壊しにいく (docs/care.md の「画面」)。中身は架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import { press, signUp } from './support/identity.ts';
import {
  button,
  fill,
  openDetails,
  pressReady,
  row,
  secondDevice,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';
import { create, openKeys, type Person, person } from './support/shared.ts';

test.beforeEach(async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const care = (page: Page) => section(page, 'メンテ');
const vehicle = (page: Page) => section(page, '車両情報');
const frame = (page: Page) => section(page, 'そろそろやること');
const summary = (page: Page) => care(page).getByText(/^やった記録 \d+ 件を見る$/);
const records = (page: Page) => care(page).locator('.rows').getByRole('listitem');
const recorded = (page: Page) => page.getByText(/をやったことを記録しました。/);
const moved = (page: Page) => page.getByText('ほかの画面か端末で変わっていました。');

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

async function register(page: Page, kind: string, fields: Record<string, string>): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, kind);
  if (Object.keys(fields).length > 1) await openDetails(page);
  await fill(page, fields);
  await pressReady(page, '保存する');
  await expect(title(page, fields['名前'] ?? fields['製品の名前'] ?? '')).toBeVisible();
}

async function addTask(page: Page, fields: Record<string, string>, example?: string) {
  await tab(page, 'やることを足す').click();
  if (example) await page.getByRole('radio', { name: example, exact: true }).check();
  await fill(page, fields);
  await pressReady(page, '保存する');
  await expect(care(page)).toBeVisible();
}

async function done(page: Page, name: string, fields: Record<string, string> = {}): Promise<void> {
  await pressReady(page, `${name}をやった`);
  const more = page.locator('.entry-panel details');
  if (Object.keys(fields).length > 0) await more.locator('summary').click();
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

test('2 つのタブで同じ「やった」を押し、片方を開いたまま、もう片方でやることを直す・消す', async ({
  page,
}) => {
  await signUp(page, 'e2e-380@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'あおぞら号' });
  await addTask(page, { 前にやった日: await dayBefore(page, 200) }, 'オイル交換');
  await sent(page);
  const detail = new URL(page.url()).pathname;
  // `deaf` の間は、ほかのタブの知らせを聞かない。読み込み直すと戻る
  await page.context().addInitScript(() => {
    BroadcastChannel.prototype.addEventListener = function (
      this: BroadcastChannel,
      type: string,
      listener: EventListener,
    ) {
      const heard = (event: Event) => {
        if (!('deaf' in globalThis)) listener(event);
      };
      EventTarget.prototype.addEventListener.call(this, type, heard);
    };
  });
  // 開いたタブがはじめの受け取りを終える前に進めると、片方で記録したものを、そこで受け取ってしまう
  const received = page
    .context()
    .waitForEvent(
      'response',
      (response) => response.url().includes('/products?after=') && response.frame().page() !== page,
    );
  const other = await open(page, detail);
  await received;
  errors.push(...watchErrors(other));

  // 両方で開き、片方で記録したことが画面に届く前に、もう片方でも押す
  await pressReady(page, 'オイル交換をやった');
  await pressReady(other, 'オイル交換をやった');
  await other.evaluate(() => Object.assign(globalThis, { deaf: true }));
  await pressReady(page, '記録する');
  await expect(summary(page)).toHaveText('やった記録 2 件を見る');
  await pressReady(other, '記録する');
  await expect(other.getByText('ほかで変わっていました。')).toBeVisible();
  await sent(page);
  await page.reload();
  await expect(summary(page)).toHaveText('やった記録 2 件を見る');
  await other.reload();

  // 開いている間に、名前が変わる
  await pressReady(other, 'オイル交換をやった');
  await page.getByRole('link', { name: /^オイル交換 ?を直す/ }).click();
  await fill(page, { やること: 'エンジンオイル' });
  await pressReady(page, '保存する');
  await expect(other.locator('.entry-panel')).toHaveAttribute('aria-label', /エンジンオイル/);
  await expect(moved(other)).toBeVisible();

  // 直す画面を開いている間に、やることが消える
  const editing = await open(page, detail);
  await editing.getByRole('link', { name: /^エンジンオイル ?を直す/ }).click();
  await expect(title(editing, 'メンテを直す')).toBeVisible();
  const watching = await open(page, detail);
  await summary(watching).click();
  await records(watching).first().getByRole('link').click();
  await expect(title(watching, 'メンテの記録')).toBeVisible();

  await page.getByRole('link', { name: /^エンジンオイル ?を直す/ }).click();
  await pressReady(page, 'このメンテを消す');
  await pressReady(page, '消す');
  await expect(care(page)).not.toContainText('エンジンオイル');
  await expect(other.locator('.entry-panel')).toHaveCount(0);
  await expect(care(other)).not.toContainText('エンジンオイル');
  await expect(title(editing, 'このメンテは見つかりません')).toBeVisible();
  await expect(title(watching, 'この記録は見つかりません')).toBeVisible();
  await sent(page);
  await page.reload();
  await expect(care(page)).not.toContainText('エンジンオイル');
  await expect(care(page).locator('.rows')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('「記録する」の連打は 1 回分。つながらない間の、足す・やった・直す・消すは、つなぐと届く', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-381@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'あおぞら号' });
  await sent(page);
  const detail = new URL(page.url()).pathname;
  await context.setOffline(true);
  await addTask(page, { 前にやった日: await dayBefore(page, 40) }, '洗車');
  await addTask(page, { 前にやった日: await dayBefore(page, 100) }, 'ワイパー');
  await pressReady(page, '洗車をやった');
  await button(page, '記録する').dblclick();
  await expect(recorded(page)).toBeFocused();
  await expect(summary(page)).toHaveText('やった記録 3 件を見る');
  await summary(page).click();
  await records(page).first().getByRole('link').click();
  await fill(page, { 払った額: '1,234' });
  await pressReady(page, '保存する');
  await page.getByRole('link', { name: /^洗車 ?を直す/ }).click();
  await fill(page, { やること: '手洗い' });
  await pressReady(page, '保存する');
  await page.getByRole('link', { name: /^ワイパー ?を直す/ }).click();
  await pressReady(page, 'このメンテを消す');
  await pressReady(page, '消す');
  await tab(page, '車両情報を入れる').click();
  await fill(page, { タイヤのサイズ: '155/65R14', ナンバー: '架空 300' });
  await button(page, '保存する').dblclick();
  await expect(vehicle(page)).toContainText('155/65R14');
  await context.setOffline(false);
  await sent(page);
  await page.goto(detail);
  await expect(summary(page)).toHaveText('やった記録 2 件を見る');
  await summary(page).click();
  await expect(records(page).filter({ hasText: '1,234円' })).toContainText('手洗い');
  await expect(care(page)).not.toContainText('ワイパー');
  await expect(vehicle(page)).toContainText('架空 300');
  expect(errors).toEqual([]);
});

test('走行距離は、値か日付を変えたらまた確かめ、直していなければ確かめない。畳んだ欄の中でも出る', async ({
  page,
}) => {
  await signUp(page, 'e2e-382@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'あおぞら号', 購入日: await dayBefore(page, 400) });
  await addTask(page, {}, '洗車');
  await done(page, '洗車', { やった日: await dayBefore(page, 60), '走行距離（km）': '45210' });
  const asked = page.getByText(/つじつまが合いません/);
  const more = page.locator('.entry-panel details');
  const odometer = page.getByLabel('走行距離（km）');

  await pressReady(page, '洗車をやった');
  await more.locator('summary').click();
  await odometer.fill('100');
  await more.locator('summary').click();
  await expect(more).not.toHaveAttribute('open');
  await button(page, '記録する').click();
  await expect(asked).toBeVisible();
  await expect(odometer).toBeVisible();
  await expect(odometer).toBeFocused();
  await expect(button(page, 'このまま記録する')).toBeVisible();

  // 値を変えたら、また確かめる
  await odometer.fill('101');
  await expect(button(page, '記録する')).toBeVisible();
  await button(page, '記録する').click();
  await expect(button(page, 'このまま記録する')).toBeVisible();
  // 日付を変えても、また確かめる
  await fill(page, { やった日: await dayBefore(page, 1) });
  await button(page, '記録する').click();
  await expect(button(page, 'このまま記録する')).toBeVisible();
  // 形の誤りは、確かめではなく、直してもらう
  await odometer.fill('4万');
  await button(page, '記録する').click();
  await expect(page.getByText(/走行距離は、「45210」のように/)).toBeVisible();
  await expect(asked).toHaveCount(0);
  await odometer.fill('101');
  await button(page, '記録する').click();
  await pressReady(page, 'このまま記録する');
  await expect(summary(page)).toHaveText('やった記録 2 件を見る');

  // 直していない値は、ほかの欄を直しても確かめない
  await summary(page).click();
  await records(page).filter({ hasText: '101 km' }).getByRole('link').click();
  await fill(page, { メモ: '泡で' });
  await pressReady(page, '保存する');
  await expect(care(page)).toBeVisible();

  // 買ったときの走行距離も同じ
  await tab(page, '車両情報を入れる').click();
  await fill(page, { '買ったときの走行距離（km）': '90000' });
  await button(page, '保存する').click();
  await expect(asked).toBeVisible();
  await fill(page, { '買ったときの走行距離（km）': '90001' });
  await button(page, '保存する').click();
  await expect(button(page, 'このまま保存する')).toBeVisible();
  await pressReady(page, 'このまま保存する');
  await expect(vehicle(page)).toContainText('90,001 km');
  await tab(page, '車両情報を直す').click();
  await fill(page, { 色: 'あお' });
  await pressReady(page, '保存する');
  await expect(vehicle(page)).toContainText('あお');
  expect(errors).toEqual([]);
});

/** 足す・やった・直すの道が、どれもない */
async function noWays(page: Page): Promise<void> {
  await expect(page.getByRole('link', { name: 'やることを足す', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /をやった$/ })).toHaveCount(0);
  await expect(care(page).getByRole('link')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^車両情報を/ })).toHaveCount(0);
}

/** 詳細から、足す・直す画面の場所を集める */
async function formPaths(page: Page): Promise<string[]> {
  await summary(page).click();
  const record = await records(page).first().getByRole('link').getAttribute('href');
  const link = async (name: string | RegExp) =>
    (await page.getByRole('link', { name, exact: true }).getAttribute('href')) ?? '';
  return [
    await link('やることを足す'),
    await link(/^洗車 ?を直す/),
    record ?? '',
    await link('車両情報を直す'),
  ];
}

async function carWithAll(page: Page, name: string): Promise<void> {
  await register(page, '車', { 名前: name });
  await addTask(page, { 前にやった日: await dayBefore(page, 40) }, '洗車');
  await tab(page, '車両情報を入れる').click();
  await fill(page, { タイヤのサイズ: '155/65R14' });
  await pressReady(page, '保存する');
  await expect(vehicle(page)).toContainText('155/65R14');
  await sent(page);
}

test('手放した車と消した車には、足す・やった・直すが出ず、期限の枠にも出ない', async ({ page }) => {
  await signUp(page, 'e2e-383@example.com');
  const errors = watchErrors(page);
  await carWithAll(page, 'ゆうやけ号');
  const detail = new URL(page.url()).pathname;
  const paths = await formPaths(page);
  await tab(page, '期限').click();
  await expect(frame(page).getByRole('listitem')).toHaveCount(1);

  await page.goto(detail);
  await pressReady(page, '手放した');
  await pressReady(page, '手放したものに移す');
  await expect(page.getByText('手放したものです。')).toBeVisible();
  await noWays(page);
  await expect(vehicle(page)).toContainText('155/65R14');
  await expect(summary(page)).toBeVisible();
  await tab(page, '期限').click();
  await expect(frame(page)).toHaveCount(0);
  await sent(page);

  await page.goto(detail);
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await expect(page.getByText('を消しました')).toBeVisible();
  await sent(page);
  await tab(page, '期限').click();
  await expect(frame(page)).toHaveCount(0);
  for (const path of [detail, ...paths]) {
    await page.goto(path);
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expect(button(page, '保存する'), path).toHaveCount(0);
    await expect(page.getByRole('button', { name: /をやった$|^このメンテ|^この記録/ })).toHaveCount(
      0,
    );
  }
  expect(errors).toEqual([]);
});

test('車でも家でもない種類と、家の車両情報は、URL で開いても入れられない', async ({ page }) => {
  await signUp(page, 'e2e-384@example.com');
  const errors = watchErrors(page);
  const absent = '000000000000';
  for (const [kind, name] of [
    ['製品', '架空の掃除機'],
    ['消耗品', 'ほしぞら洗剤'],
  ] as const) {
    await register(page, kind, kind === '製品' ? { 製品の名前: name } : { 名前: name });
    await sent(page);
    await expect(care(page)).toHaveCount(0);
    await expect(vehicle(page)).toHaveCount(0);
    const detail = new URL(page.url()).pathname;
    for (const [path, heading] of [
      ['care/new', 'このメンテは見つかりません'],
      [`care/${absent}`, 'このメンテは見つかりません'],
      [`care-log/${absent}`, 'この記録は見つかりません'],
      ['vehicle', '車両情報を入れられるのは、車だけです'],
    ] as const) {
      await page.goto(`${detail}/${path}`);
      await expect(title(page, heading), `${kind} ${path}`).toBeVisible();
    }
    await page.goto(detail);
  }
  await register(page, '家', { 名前: 'みなも荘' });
  await sent(page);
  const home = new URL(page.url()).pathname;
  await expect(vehicle(page)).toHaveCount(0);
  await page.goto(`${home}/vehicle`);
  await expect(title(page, '車両情報を入れられるのは、車だけです')).toBeVisible();
  await page.goto(`${home}/care/new`);
  await expect(title(page, 'メンテを足す')).toBeVisible();
  await expect(page.getByLabel('走行距離の間隔（km）')).toHaveCount(0);
  await page.goto(`${home}/care/${absent}`);
  await expect(title(page, 'このメンテは見つかりません')).toBeVisible();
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

test('「見るだけ」の保管庫の車には、足す・やった・直すが出ず、URL で開いても直せない', async ({
  browser,
}: {
  browser: Browser;
}) => {
  test.setTimeout(300_000);
  const aoi = await person(browser, 'e2e-385@example.com');
  const sora = await person(browser, 'e2e-386@example.com');
  await create(aoi, SHARED);
  await admit(aoi, sora);
  await aoi.page.goto('/');
  await tab(aoi.page, '一覧').click();
  await startNew(aoi.page, '車');
  await fill(aoi.page, { 名前: '共有の車' });
  await aoi.page.getByRole('radio', { name: `${SHARED}（共有）` }).check();
  await pressReady(aoi.page, '保存する');
  await addTask(aoi.page, { 前にやった日: await dayBefore(aoi.page, 40) }, '洗車');
  await tab(aoi.page, '車両情報を入れる').click();
  await fill(aoi.page, { ナンバー: '架空 300' });
  await pressReady(aoi.page, '保存する');
  await expect(vehicle(aoi.page)).toContainText('架空 300');
  await sent(aoi.page);
  const detail = new URL(aoi.page.url()).pathname;
  const paths = await formPaths(aoi.page);

  const { page } = sora;
  await page.goto('/');
  await page.goto(detail);
  await expect(care(page)).toContainText('洗車');
  await expect(vehicle(page)).toContainText('架空 300');
  await noWays(page);
  await page.goto('/');
  await tab(page, '期限').click();
  await expect(frame(page).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /をやった$/ })).toHaveCount(0);
  for (const path of paths) {
    await page.goto(path);
    await expect(title(page, 'ここでは直せません'), path).toBeVisible();
  }
  for (const each of [aoi, sora]) {
    expect(each.errors).toEqual([]);
    await each.page.context().close();
  }
});

/** 画面の文字・属性・欄の値に、隠した額が残っていないか */
async function noAmounts(page: Page, amounts: RegExp): Promise<void> {
  const text = await page.evaluate(() => {
    const values = Array.from(document.querySelectorAll('input'), ({ value }) => value);
    return [document.documentElement.outerHTML, ...values].join('\n').replaceAll(',', '');
  });
  expect(text, page.url()).not.toMatch(amounts);
}

async function hideAmounts(page: Page): Promise<void> {
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: '金額を隠す' }).click();
  await expect(page.getByRole('switch', { name: '金額を隠す' })).toBeChecked();
}

test('金額を隠すと、期限の枠の「やった」にも、誤りの文や確かめにも、ほかで直された後にも出ない', async ({
  page,
}) => {
  await signUp(page, 'e2e-387@example.com');
  await register(page, '車', { 名前: 'あおぞら号' });
  await addTask(page, {}, '洗車');
  await done(page, '洗車', {
    やった日: await dayBefore(page, 40),
    払った額: '73451',
    '走行距離（km）': '45210',
  });
  await sent(page);
  const detail = new URL(page.url()).pathname;
  await summary(page).click();
  const link = (await records(page).first().getByRole('link').getAttribute('href')) ?? '';
  await hideAmounts(page);
  const amounts = /73451|61234/;

  await tab(page, '期限').click();
  await pressReady(page, 'あおぞら号の洗車をやった');
  await expect(page.getByLabel('払った額')).toHaveValue('•••円');
  await noAmounts(page, amounts);
  await page.locator('.entry-panel details summary').click();
  await page.getByLabel('走行距離（km）').fill('1');
  await button(page, '記録する').click();
  await expect(page.getByText(/つじつまが合いません/)).toBeVisible();
  await noAmounts(page, amounts);

  await page.goto(link);
  await expect(page.getByLabel('払った額')).toHaveValue('•••円');
  const other = await open(page, link);
  await expect(other.getByLabel('払った額')).toHaveValue('•••円');
  await page.getByLabel('払った額').fill('61234');
  await pressReady(page, '保存する');
  await expect(care(page)).toBeVisible();
  await expect(moved(other)).toBeVisible();
  await noAmounts(other, amounts);
  await button(other, 'この記録を消す').click();
  await noAmounts(other, amounts);
  await page.goto(detail);
  await summary(page).click();
  await noAmounts(page, amounts);
});

test('画面から入れた車両情報と記録が 2 台で重なると、選ぶ画面に出る。金額は隠れる', async ({
  browser,
  page,
}) => {
  const email = 'e2e-388@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await register(page, '車', { 名前: 'あおぞら号' });
  await addTask(page, {}, '洗車');
  await done(page, '洗車', { やった日: await dayBefore(page, 40), 払った額: '1000' });
  await sent(page);
  const detail = new URL(page.url()).pathname;
  await hideAmounts(page);
  await page.goto(detail);

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const other = await secondDevice(phone, email, code, recoveryKey);
  await row(other, 'あおぞら号').click();
  const edit = async (target: Page, price: string, plate: string) => {
    await summary(target).click();
    await records(target).first().getByRole('link').click();
    const field = target.getByLabel('払った額');
    await field.click();
    await field.fill(price);
    await pressReady(target, '保存する');
    await tab(target, '車両情報を入れる').click();
    await fill(target, { ナンバー: plate });
    await pressReady(target, '保存する');
    await expect(vehicle(target)).toContainText(plate);
  };
  await page.route('**/api/library/vaults/*/products/*', (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue(),
  );
  await edit(page, '73451', '架空 300');
  await edit(other, '86294', '架空 500');
  await sent(other);
  await page.unroute('**/api/library/vaults/*/products/*');
  await page.reload();
  await page.getByRole('link', { name: '残すほうを選ぶ' }).click();
  await expect(page.locator('.option strong')).toHaveCount(2);
  const seen: string[] = [];
  for (let step = 0; step < 2; step += 1) {
    await noAmounts(page, /73451|86294/);
    const reveal = button(page, '選ぶ間だけ金額を見る');
    const heading = await page.locator('.overlap-heading').innerText();
    if (await reveal.isVisible()) await reveal.click();
    seen.push(heading, ...(await page.locator('.option strong').allInnerTexts()));
    await pressReady(page, 'これを残す');
  }
  const all = seen.join('\n');
  for (const text of ['メンテの記録', '73,451円', '86,294円', 'ナンバーと車台番号', '架空 500']) {
    expect(all).toContain(text);
  }
  await expect(vehicle(page)).toContainText('架空 300');
  await sent(page);
  await phone.close();
});
