// 共有の保管庫の中身を壊しにいく。入力中や送る前に「見るだけ」に下げる、端末の控えが古い・壊れている。
// 名前と製品は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { press } from './support/identity.ts';
import {
  button,
  fill,
  openDetails,
  pressReady,
  row,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';
import { create, openKeys, type Person, person } from './support/shared.ts';

const HOME = 'みどり家';

async function openVault(page: Page) {
  await page.goto('/settings');
  await page.getByRole('link', { name: new RegExp(`^${HOME} `) }).click();
  await expect(title(page, `${HOME}の保管庫`)).toBeVisible();
}

async function admit(owner: Person, guest: Person) {
  await openVault(owner.page);
  await press(owner.page, '人を招く');
  await owner.page.getByRole('radio', { name: '編集できる' }).check();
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

async function lower(owner: Person) {
  await openVault(owner.page);
  await owner.page.getByRole('button', { name: /^そら/ }).click();
  await owner.page.getByRole('radio', { name: '見るだけ' }).check();
  await pressReady(owner.page, '保存');
  await expect(title(owner.page, `${HOME}の保管庫`)).toBeVisible();
}

/** 起動の確かめの途中で切れた知らせは使われないので、画面に出るまで、切り直す */
async function offline(page: Page, value: boolean): Promise<void> {
  await expect(async () => {
    await page.context().setOffline(!value);
    await page.context().setOffline(value);
    await expect(page.getByText('オフラインです')).toHaveCount(value ? 1 : 0, { timeout: 1_000 });
  }).toPass();
}

async function register(page: Page, name: string) {
  await page.goto('/');
  await tab(page, '一覧').click();
  await startNew(page);
  await openDetails(page);
  await fill(page, { 製品の名前: name });
  await page.getByRole('radio', { name: `${HOME}（共有）` }).check();
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await sent(page);
}

test('登録の入力中に下げられたら、入力を残して断り、自分の保管庫を選べば保存できる', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-266@example.com');
  const sora = await person(browser, 'e2e-267@example.com');
  await create(aoi, HOME);
  await admit(aoi, sora);

  const { page } = sora;
  await page.goto('/');
  await tab(page, '一覧').click();
  await startNew(page);
  await openDetails(page);
  await fill(page, { 製品の名前: '架空の扇風機' });
  await page.getByRole('radio', { name: `${HOME}（共有）` }).check();
  await lower(aoi);
  // つながり直すと、できることを聞き直す
  await offline(page, true);
  await offline(page, false);
  await expect(page.getByRole('radio', { name: `${HOME}（共有）` })).toHaveCount(0);
  await pressReady(page, '保存する');
  await expect(page.getByText('「見るだけ」になりました')).toBeVisible();
  await expect(page.getByLabel('製品の名前', { exact: true })).toHaveValue('架空の扇風機');
  // 選ぶと、選べるものが 1 つになり、ボタンは消える
  await page.getByRole('radio', { name: '自分（あなただけ）' }).click();
  await expect(page.getByText('入れる保管庫：自分（あなただけが見られます）')).toBeVisible();
  await pressReady(page, '保存する');
  await expect(title(page, '架空の扇風機')).toBeVisible();
  await sent(page);
  await expect(page.getByText('自分の保管庫。見られる人：あなただけ')).toBeVisible();
  await aoi.page.goto('/');
  await tab(aoi.page, '一覧').click();
  await expect(row(aoi.page, '架空の扇風機')).toHaveCount(0);
  for (const each of [aoi, sora]) await each.page.context().close();
});

test('送る前に下げられた変更は、自分の保管庫に入れられる', async ({ browser }) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-268@example.com');
  const sora = await person(browser, 'e2e-269@example.com');
  await create(aoi, HOME);
  await admit(aoi, sora);
  await register(aoi.page, '架空の冷蔵庫');

  const { page } = sora;
  await page.goto('/');
  await tab(page, '一覧').click();
  await row(page, '架空の冷蔵庫').click();
  await offline(page, true);
  await pressReady(page, '編集');
  await fill(page, { 型番: 'MN-9' });
  await pressReady(page, '保存する');
  await expect(button(page, '編集')).toBeVisible();
  await lower(aoi);
  await offline(page, false);
  await expect(page.getByText('「見るだけ」になったので、送れませんでした')).toBeVisible();
  await expect(button(page, 'もう一度送る')).toHaveCount(0);
  await pressReady(page, '自分だけの保管庫に入れる');
  await tab(page, '一覧').click();
  await expect(row(page, '架空の冷蔵庫')).toHaveCount(2);
  await sent(page);
  await aoi.page.goto('/');
  await tab(aoi.page, '一覧').click();
  await expect(row(aoi.page, '架空の冷蔵庫')).toHaveCount(1);
  await expect(row(aoi.page, 'MN-9')).toHaveCount(0);
  for (const each of [aoi, sora]) await each.page.context().close();
});

/** 端末の控えの、共有の保管庫の行を書き換える。@returns 書き換える前の、名前や人の暗号文 */
const rewriteProfile = (page: Page, how: 'keep' | 'delete' | 'break') =>
  page.evaluate(async (how) => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(new Error('IndexedDB'));
        };
      });
    const database = await done(indexedDB.open('torisetsu-library'));
    const vaults = database.transaction('vaults', 'readwrite').objectStore('vaults');
    const [keys, rows] = await Promise.all([
      done(vaults.getAllKeys()),
      done(vaults.getAll() as IDBRequest<{ profile?: { content: Uint8Array } }[]>),
    ]);
    const at = rows.findIndex((row) => row.profile !== undefined);
    const found = rows[at];
    const key = keys[at];
    if (!found?.profile || key === undefined) {
      database.close();
      return null;
    }
    const text = new TextDecoder().decode(found.profile.content);
    if (how === 'delete') delete found.profile;
    if (how === 'break' && found.profile) found.profile.content = found.profile.content.slice(0, 5);
    if (how !== 'keep') await done(vaults.put(found, key));
    database.close();
    return text;
  }, how);

test('控えは読める形で置かず、前の版の行でも、壊れていても、つながらずに開ける', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-270@example.com');
  await create(aoi, HOME);
  const { page } = aoi;
  await register(page, '架空の冷蔵庫');
  await page.getByText(`${HOME}の保管庫。`).waitFor();
  const path = new URL(page.url()).pathname;
  await expect.poll(() => rewriteProfile(page, 'keep')).not.toBeNull();
  const held = await rewriteProfile(page, 'keep');
  expect(held).not.toContain(HOME);
  expect(held).not.toContain('あおい');
  await page.evaluate(() => navigator.serviceWorker.ready);

  for (const how of ['delete', 'break'] as const) {
    await page.context().setOffline(false);
    await page.goto(path);
    await expect(page.getByText(`${HOME}の保管庫。`)).toBeVisible();
    await expect.poll(() => rewriteProfile(page, 'keep')).not.toBeNull();
    await page.context().setOffline(true);
    await rewriteProfile(page, how);
    await page.goto(path);
    await expect(title(page, '架空の冷蔵庫')).toBeVisible();
    await expect(page.getByText('共有の保管庫。見られる人は、つながると出ます')).toBeVisible();
    await expect(button(page, '編集')).toBeVisible();
  }
  await page.context().setOffline(false);
  await page.goto(path);
  await expect(page.getByText(`${HOME}の保管庫。`)).toBeVisible();
  expect(aoi.errors).toEqual([]);
  await page.context().close();
});
