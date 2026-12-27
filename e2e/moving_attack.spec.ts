// 記録を移すときの、本物の IndexedDB の付け替え (rehome と transfer)。名前と製品は架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import {
  fill,
  pressReady,
  row,
  secondDevice,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';
import { draw, openNewDocument, pick, save } from './support/photos.ts';
import { create, type Person, person } from './support/shared.ts';

const HOME = 'みどり家';
const SHARED = `${HOME}（共有）`;

/** 端末の DB の、行の鍵。[アカウント, 保管庫, 製品かファイル, (断片の番号)] */
function keysOnDevice(page: Page) {
  return page.evaluate(async () => {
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
    const read = async (name: string) =>
      (await done(
        database.transaction(name).objectStore(name).getAllKeys(),
      )) as unknown as string[][];
    const [files, chunks, placed, outbox] = await Promise.all(
      ['files', 'chunks', 'placed', 'outbox'].map(read),
    );
    database.close();
    const places = (keys: string[][] = []) => keys.map((key) => `${key[1] ?? ''} ${key[2] ?? ''}`);
    return {
      files: places(files),
      chunks: places(chunks),
      placed: places(placed),
      outbox: places(outbox),
    };
  });
}

const vaultOf = (place: string | undefined) => place?.split(' ')[0] ?? '';
const itemOf = (place: string | undefined) => place?.split(' ')[1] ?? '';

async function register(page: Page, name: string) {
  await tab(page, '一覧').click();
  await startNew(page);
  await fill(page, { 製品の名前: name });
  const mine = page.getByRole('radio', { name: '自分（あなただけ）' });
  if (await mine.isVisible()) await mine.check();
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await sent(page);
}

async function addPhoto(page: Page) {
  await openNewDocument(page);
  await pick(page, await draw(page, { width: 400, height: 300 }));
  await save(page, 1);
}

async function moveToShared(page: Page) {
  await pressReady(page, '別の保管庫へ移す');
  const form = page.getByRole('form', { name: '別の保管庫へ移す' });
  await form.getByRole('radio', { name: SHARED }).check();
  await form.getByRole('button', { name: '移す', exact: true }).click();
  await expect(page.getByText(`「${HOME}」へ移しました。`)).toBeVisible();
}

async function offline(page: Page, value: boolean): Promise<void> {
  await expect(async () => {
    await page.context().setOffline(!value);
    await page.context().setOffline(value);
    await expect(page.getByText('オフラインです')).toHaveCount(value ? 1 : 0, { timeout: 1_000 });
  }).toPass();
}

async function owner(browser: Browser, email: string): Promise<Person> {
  const aoi = await person(browser, email);
  await create(aoi, HOME);
  await aoi.page.goto('/');
  return aoi;
}

async function openDocument(page: Page) {
  await page
    .getByRole('link', { name: /保証書|その他|レシート|説明書/ })
    // 書類の付いた版が届く前は、「説明書を足す」だけがある
    .filter({ hasNotText: 'を足す' })
    .first()
    .click();
  await expect(page.locator('main img, main canvas').first()).toBeVisible();
}

test('「端末に置く」の印と断片は、移した先の鍵の場所へ付け替わり、電波がなくても開ける', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { page, errors } = await owner(browser, 'e2e-286@example.com');
  await register(page, '架空の扇風機');
  await addPhoto(page);
  await sent(page);
  await page.getByRole('checkbox', { name: 'この製品の書類を端末に置く' }).click();
  await expect(page.getByText('すべて、この端末にあります。')).toBeVisible();
  const before = await keysOnDevice(page);
  expect([before.placed.length, before.files.length]).toEqual([1, 1]);
  const got: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'GET' && request.url().includes('/chunks/')) got.push(request.url());
  });

  await moveToShared(page);
  await expect(page.getByText('すべて、この端末にあります。')).toBeVisible();

  const after = await keysOnDevice(page);
  expect([after.placed.length, after.files.length, after.chunks.length]).toEqual([
    1,
    1,
    before.chunks.length,
  ]);
  const moved = vaultOf(after.placed[0]);
  expect(moved).not.toBe(vaultOf(before.placed[0]));
  expect(itemOf(after.placed[0])).not.toBe(itemOf(before.placed[0]));
  expect(after.files).toEqual([`${moved} ${itemOf(before.files[0])}`]);
  expect(after.chunks.map(vaultOf)).toEqual(before.chunks.map(() => moved));

  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await offline(page, true);
  await page.reload();
  await expect(title(page, '架空の扇風機')).toBeVisible();
  await openDocument(page);
  expect(got).toEqual([]);
  expect(errors).toEqual([]);
  await page.context().close();
});

test('送っていない写真は、閉じて開き直しても、移した先の鍵で付け替えて送る', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const email = 'e2e-287@example.com';
  const aoi = await owner(browser, email);
  await register(aoi.page, '架空の除湿機');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const away = await secondDevice(context, email, aoi.code, aoi.recoveryKey);
  const errors: string[] = [];
  context.on('weberror', (error) => errors.push(error.error().message));
  await row(away, '架空の除湿機').click();
  await expect(title(away, '架空の除湿機')).toBeVisible();
  await away.evaluate(() => navigator.serviceWorker.ready);
  await offline(away, true);
  await addPhoto(away);
  await expect.poll(async () => (await keysOnDevice(away)).outbox.length).toBe(1);
  const before = await keysOnDevice(away);
  expect(before.files).toHaveLength(1);
  await away.close();

  await moveToShared(aoi.page);

  await context.setOffline(false);
  const back = await context.newPage();
  await back.goto('/');
  await tab(back, '一覧').click();
  await back.getByRole('link', { name: /別の保管庫へ移されています/ }).click();
  await back.getByRole('button', { name: /^「.+」に入れる$/ }).click();
  await expect.poll(async () => (await keysOnDevice(back)).outbox).toEqual([]);
  await back.goto('/');
  await tab(back, '一覧').click();
  await row(back, '架空の除湿機').click();
  await expect(title(back, '架空の除湿機')).toBeVisible();
  await sent(back);
  const after = await keysOnDevice(back);
  // 元の場所には、何も残らない。写真は、新しい ID と鍵で、移した先にある
  for (const places of [after.files, after.chunks]) {
    expect(places.length).toBeGreaterThan(0);
    expect(places.map(vaultOf)).not.toContain(vaultOf(before.files[0]));
    expect(places.map(itemOf)).not.toContain(itemOf(before.files[0]));
  }
  await openDocument(back);

  // 移した端末でも、写真を開ける
  await aoi.page.goto('/');
  await tab(aoi.page, '一覧').click();
  await row(aoi.page, '架空の除湿機').click();
  await openDocument(aoi.page);
  expect([...errors, ...aoi.errors]).toEqual([]);
  await context.close();
  await aoi.page.context().close();
});
