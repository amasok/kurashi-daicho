// 共有の保管庫の中身を、2 人の端末で使う (docs/stage-5.md)。名前と製品は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, press } from './support/identity.ts';
import {
  button,
  fill,
  openDeleted,
  openDetails,
  pressReady,
  remove,
  row,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';
import { create, openKeys, type Person, person } from './support/shared.ts';

const [HOME, CAMP] = ['みどり家', 'キャンプ'];
const WIDTHS = [320, 390, 1200];

/** どの幅でも横にはみ出さない。SHARED_SHOTS に置き場所を渡したときだけ、写真も撮る */
async function look(page: Page, name: string) {
  const directory = process.env.SHARED_SHOTS;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

async function openVault(page: Page, name: string) {
  await page.goto('/settings');
  await page.getByRole('link', { name: new RegExp(`^${name} `) }).click();
  await expect(title(page, `${name}の保管庫`)).toBeVisible();
}

/** 招いて、申し込んで、認めるまで */
async function admit(owner: Person, guest: Person, name: string, role: string) {
  await openVault(owner.page, name);
  await press(owner.page, '人を招く');
  await owner.page.getByRole('radio', { name: role }).check();
  await press(owner.page, 'リンクを作る');
  await openKeys(owner);
  const link = await owner.page.getByLabel('招待のリンク', { exact: true }).inputValue();
  await press(owner.page, '渡しました');
  await guest.page.goto(link);
  await guest.page.getByLabel('あなたの名前').fill('そら');
  await press(guest.page, '参加を申し込む');
  await openKeys(guest);
  await expect(guest.page.getByText('参加を申し込みました')).toBeVisible();
  await openVault(owner.page, name);
  await press(owner.page, '申し込みを見る');
  await openKeys(owner);
  await press(owner.page, '参加を認める');
  await expect(owner.page.getByText('参加を認めました')).toBeVisible();
}

/** 一覧を開き直して、記録を開く */
async function open(page: Page, name: string) {
  await page.goto('/');
  await tab(page, '一覧').click();
  await row(page, name).click();
  await expect(title(page, name)).toBeVisible();
}

async function register(page: Page, kind: string, fields: Record<string, string>, vault: string) {
  await page.goto('/');
  await tab(page, '一覧').click();
  await startNew(page, kind);
  await openDetails(page);
  await fill(page, fields);
  await page.getByRole('radio', { name: vault }).check();
  await pressReady(page, '保存する');
  await expect(title(page, fields['製品の名前'] ?? fields['名前'] ?? '')).toBeVisible();
  await sent(page);
}

async function edit(page: Page, fields: Record<string, string>) {
  await pressReady(page, '編集');
  await fill(page, fields);
  await pressReady(page, '保存する');
  await expect(button(page, '編集')).toBeVisible();
}

/** 起動の確かめの途中で切れた知らせは使われないので、画面に出るまで、切り直す */
async function offline(page: Page, value: boolean): Promise<void> {
  await expect(async () => {
    await page.context().setOffline(!value);
    await page.context().setOffline(value);
    await expect(page.getByText('オフラインです')).toHaveCount(value ? 1 : 0, { timeout: 1_000 });
  }).toPass();
}

test('2 人で足す・直す・消すが伝わり、オフラインの編集が重なってもまとまる', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-261@example.com');
  const sora = await person(browser, 'e2e-262@example.com');
  await create(aoi, HOME);
  await admit(aoi, sora, HOME, '編集できる');

  // 足す
  await aoi.page.goto('/');
  await startNew(aoi.page);
  await expect(aoi.page.getByRole('radio', { name: '自分（あなただけ）' })).toBeChecked();
  await aoi.page.getByRole('radio', { name: `${HOME}（共有）` }).check();
  await expect(aoi.page.getByText('見られる人：あなた、そら')).toBeVisible();
  await look(aoi.page, '01-new');
  await register(aoi.page, '製品', { 製品の名前: '架空の冷蔵庫' }, `${HOME}（共有）`);
  await open(sora.page, '架空の冷蔵庫');
  await expect(sora.page.getByText(`${HOME}の保管庫。見られる人：あなた、あおい`)).toBeVisible();
  await expect(sora.page.getByText('入れた人：あおい')).toBeVisible();
  await look(sora.page, '02-product');

  // 直す
  await edit(sora.page, { メーカー: 'ミナト電機' });
  await sent(sora.page);
  await expect(sora.page.getByText('入れた人：あおい')).toBeVisible();
  await open(aoi.page, '架空の冷蔵庫');
  await expect(aoi.page.getByText('ミナト電機').last()).toBeVisible();

  // つながらない間に、別の所を直す
  await offline(aoi.page, true);
  await offline(sora.page, true);
  await edit(aoi.page, { 型番: 'MN-100' });
  await edit(sora.page, { メモ: '架空の覚え書き' });
  await offline(aoi.page, false);
  await sent(aoi.page);
  await offline(sora.page, false);
  await sent(sora.page);
  for (const { page } of [aoi, sora]) {
    await open(page, '架空の冷蔵庫');
    await expect(page.getByText('MN-100').last()).toBeVisible();
    await expect(page.getByText('架空の覚え書き').last()).toBeVisible();
  }

  // 消す。ほかの人が入れたものは、戻せるが、すぐに完全には消せない
  await remove(sora.page);
  await aoi.page.goto('/');
  await expect(row(aoi.page, '架空の冷蔵庫')).toHaveCount(0);
  await openDeleted(sora.page);
  await expect(
    sora.page.getByText('すぐに完全に消せるのは、入れた人（あおい）とオーナーだけです。'),
  ).toBeVisible();
  await expect(sora.page.getByRole('button', { name: /完全に消す/ })).toHaveCount(0);
  await look(sora.page, '03-deleted');
  await pressReady(sora.page, '架空の冷蔵庫 MN-100 を戻す');
  await sent(sora.page);
  await open(aoi.page, '架空の冷蔵庫');

  // 入れた本人は、完全に消せる
  await register(sora.page, '製品', { 製品の名前: '架空の加湿器' }, `${HOME}（共有）`);
  await remove(sora.page);
  await openDeleted(sora.page);
  // 送り終わると行が新しくなり、開いていた確かめは閉じる
  await sent(sora.page);
  await pressReady(sora.page, '架空の加湿器 を完全に消す');
  await pressReady(sora.page, '完全に消す');
  await expect(sora.page.getByText('「架空の加湿器」を完全に消しました。')).toBeVisible();

  await openVault(aoi.page, HOME);
  await expect(aoi.page.getByText('記録 1 個（2,000 個まで）')).toBeVisible();
  await look(aoi.page, '04-usage');
  for (const { page, errors } of [aoi, sora]) {
    // つながらない間の編集を送ると、先に届いた版と重なって 409 が返り、まとめ直す
    expect(errors.filter((error) => !error.includes('409 (Conflict)'))).toEqual([]);
    await page.context().close();
  }
});

test('見るだけの保管庫では、足す・直す・消すを出さず、つながらなくても同じに出す', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-263@example.com');
  const sora = await person(browser, 'e2e-264@example.com');
  await create(aoi, CAMP);
  await admit(aoi, sora, CAMP, '見るだけ');
  await register(aoi.page, '車', { 名前: '架空のワゴン' }, `${CAMP}（共有）`);
  await aoi.page.getByRole('link', { name: '支払いを足す' }).click();
  await fill(aoi.page, { 何の支払い: '駐車場代', 金額: '9000', いつから: '2026-01-01' });
  await press(aoi.page, '保存する');
  await press(aoi.page, '駐車場代の金額が変わった');
  await fill(aoi.page, { 金額: '9500' });
  await press(aoi.page, '保存する');
  await expect(aoi.page.locator('.payment .figures')).toContainText('毎月 9,500円');
  // リンクを入れるとき、だれに見えるかを出す
  await aoi.page.getByRole('link', { name: /書類を足す/ }).click();
  await press(aoi.page, 'リンクを貼る');
  await expect(aoi.page.getByText('この URL も見えます')).toBeVisible();
  await look(aoi.page, '05-link');
  await register(aoi.page, '製品', { 製品の名前: '架空のテント' }, `${CAMP}（共有）`);
  await remove(aoi.page);

  await open(sora.page, '架空のワゴン');
  const { page } = sora;
  const path = new URL(page.url()).pathname;
  const readOnly = async () => {
    await expect(
      page.getByText('この保管庫は「見るだけ」です。直したいときは、オーナーのあおいさんに'),
    ).toBeVisible();
    for (const name of [/編集/, /手放した/, /消す/, /更新/, /お知らせ/, /確かめました/]) {
      await expect(page.getByRole('main').getByRole('button', { name })).toHaveCount(0);
    }
    await expect(button(page, '編集')).toHaveCount(0);
    for (const name of [/足す/, /直す/, /写真を/]) {
      await expect(page.getByRole('main').getByRole('link', { name })).toHaveCount(0);
    }
  };
  await readOnly();
  await look(page, '06-view-only');
  for (const part of ['/edit', '/documents/new', '/picture']) {
    await page.goto(`${path}${part}`);
    await expect(title(page, 'ここでは直せません')).toBeVisible();
  }
  await look(page, '07-cannot-edit');

  await openDeleted(page);
  await expect(page.getByText('架空のテント')).toBeVisible();
  await expect(page.getByRole('button', { name: /戻す|完全に消す/ })).toHaveCount(0);
  await look(page, '08-deleted-view-only');

  // 金額が変わった記録を押しても、直す画面ではなく、詳細が開く
  await page.goto('/money');
  await page
    .getByRole('region', { name: '金額が変わった記録' })
    .getByRole('link', { name: /架空のワゴン/ })
    .click();
  await expect(title(page, '架空のワゴン')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(path);

  // 絞り込みには出し、登録先には出さない
  await page.goto('/');
  await tab(page, '一覧').click();
  const vaults = page.getByRole('group', { name: '保管庫' });
  await expect(vaults.getByRole('button')).toHaveText(['すべて', CAMP, '自分']);
  await look(page, '09-list');
  await startNew(page);
  await expect(page.getByRole('radio', { name: new RegExp(CAMP) })).toHaveCount(0);

  // つながらずに開き直しても、名前と「見るだけ」が分かる
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.goto(path);
  await readOnly();
  await page.context().setOffline(true);
  await page.goto(path);
  await expect(page.getByText(`${CAMP}の保管庫。見られる人：あなた、あおい`)).toBeVisible();
  await readOnly();
  for (const { page: each, errors } of [aoi, sora]) {
    expect(errors).toEqual([]);
    await each.context().close();
  }
});

test('「自分」と名付けた共有の保管庫を、自分だけの保管庫と見分けられる', async ({ browser }) => {
  const aoi = await person(browser, 'e2e-276@example.com');
  const { page } = aoi;
  await page.goto('/settings');
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await fill(page, { 保管庫の名前: '自分', あなたの名前: 'あおい' });
  await button(page, '作る').click();
  await openKeys(aoi);
  await expect(title(page, '自分（共有）の保管庫')).toBeVisible();
  await page.goto('/settings');
  await expect(page.getByRole('link', { name: /^自分（共有）/ })).toBeVisible();
  await page.getByRole('link', { name: /^自分 / }).click();
  await expect(title(page, '自分の保管庫')).toBeVisible();
  expect(aoi.errors).toEqual([]);
  await page.context().close();
});
