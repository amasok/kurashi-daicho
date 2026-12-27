// 説明書の PDF: 足す、読む、端末に置く、書き出す。PDF はここで組み立てる。製品は架空のもの
import { expect, type Page, test } from '@playwright/test';
import {
  broken,
  endless,
  endlessLater,
  hostile,
  linked,
  locked,
  pages,
} from './room/support/pdfs.ts';
import { startOtherSite } from './room/support/server.ts';
import { fits, signUp } from './support/identity.ts';
import {
  add,
  button,
  downloaded,
  exportedFiles,
  pressReady,
  row,
  secondDevice,
  sent,
  tab,
  title,
} from './support/library.ts';
import { addPdf, pickPdf, redOf } from './support/manuals.ts';
import { draw, filesOnDevice, openNewDocument, pick, save } from './support/photos.ts';

test.beforeEach(() => {
  // 登録と鍵の計算を、何度か挟む
  test.setTimeout(120_000);
});

async function offline(page: Page, value: boolean): Promise<void> {
  const bar = page.getByText('オフラインです');
  await expect(async () => {
    await page.context().setOffline(!value);
    await page.context().setOffline(value);
    await expect(bar).toHaveCount(value ? 1 : 0, { timeout: 1_000 });
  }).toPass();
}

const openManual = (page: Page) => page.getByRole('link', { name: '説明書を開く' }).click();
/** 2 つの断片に分かれる大きさにする。終わりの後ろの空白は、PDF.js が読み飛ばす */
const large = (pdf: Buffer) => Buffer.concat([pdf, Buffer.alloc(4_300_000, '\n')]);

test('足した PDF を、もう 1 台の端末に置き、電波がない所で読む。書き出すと同じ中身になる', async ({
  browser,
  page,
}) => {
  const email = 'e2e-160@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '炊飯器' });
  const manual = large(pages(3));
  await addPdf(page, manual, { pages: 3 });
  await sent(page);
  await openManual(page);
  expect(await redOf(page, '説明書 1 ページ')).toBe(20);
  await button(page, '次のページ').click();
  await expect.poll(() => redOf(page, '説明書 2 ページ')).toBe(40);

  const second = await secondDevice(await browser.newContext(), email, code, recoveryKey);
  await second.setViewportSize({ width: 390, height: 844 });
  await row(second, '炊飯器').click();
  await expect(second.getByRole('link', { name: '説明書を開く' })).toBeVisible();
  await second.evaluate(() => navigator.serviceWorker.ready);
  await second.reload();
  await offline(second, true);
  await expect(second.getByText('この端末にはまだありません。つながると開けます')).toBeVisible();
  const choice = second.getByRole('checkbox', { name: 'この製品の書類を端末に置く' });
  await choice.click();
  await expect(choice).toBeChecked();
  await expect(second.getByText('次につながったときに取り込みます。')).toBeVisible();
  await fits(second);
  await offline(second, false);
  await expect(second.getByText('すべて、この端末にあります。')).toBeVisible();
  expect(await filesOnDevice(second)).toMatchObject({ files: 1, chunks: 2 });

  // 1 度も開いていない説明書を、電波がない所で開き直して読む
  await offline(second, true);
  await second.reload();
  await expect(choice).toBeChecked();
  await openManual(second);
  expect(await redOf(second, '説明書 1 ページ')).toBe(20);
  await expect(second.getByText('1 / 3')).toBeVisible();
  await fits(second);
  // 下のボタンが、画面の中に収まっている
  await expect(button(second, '次のページ')).toBeInViewport({ ratio: 1 });
  expect(
    await second.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
  ).toBeLessThanOrEqual(0);
  // PDF は、鍵のない部屋の中にだけ渡す
  const frames = second.frames().filter((frame) => frame !== second.mainFrame());
  expect(await Promise.all(frames.map((frame) => frame.evaluate(() => self.origin)))).toEqual([
    'null',
  ]);

  await button(second, 'ファイルに書き出す').click();
  await expect(second.getByText('暗号化を外して、ファイルに保存しますか。')).toBeVisible();
  const { name, bytes } = await downloaded(second, () => button(second, '書き出す').click());
  expect(name).toBe('炊飯器の説明書.pdf');
  expect(bytes.equals(manual)).toBe(true);
  expect(second.context().pages()).toHaveLength(1);
});

test('PDF ではないもの・パスワード付き・壊れたもの・大きすぎるものを断り、画面は動き続ける', async ({
  page,
}) => {
  await signUp(page, 'e2e-161@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await openNewDocument(page);
  const cases: [name: string, content: Buffer, message: string][] = [
    ['HTML', Buffer.from('<!doctype html><script>alert(1)</script>'), 'PDF ではないので'],
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'PDF ではないので'],
    ['JPEG', await draw(page, { width: 10, height: 10 }), 'PDF ではないので'],
    ['パスワード付き', locked(), 'パスワードの付いた PDF は足せません'],
    ['壊れたもの', broken(), 'PDF を開けませんでした'],
    ['1 ページ目を描けないもの', endless(), '時間がかかりすぎました'],
    ['大きすぎるもの', Buffer.concat([pages(1), Buffer.alloc(30_000_000)]), '30 MB まで'],
  ];
  for (const [name, content, message] of cases) {
    await test.step(name, async () => {
      await pickPdf(page, content);
      await expect(page.getByRole('alert').getByText(message)).toBeVisible({ timeout: 40_000 });
    });
  }
  // 確かめ終わった部屋は残さない
  await expect(page.locator('iframe')).toHaveCount(0);
  await pickPdf(page, pages(2), '<img src=x>.pdf');
  await expect(page.getByText('<img src=x>.pdf')).toBeVisible();
  await expect(page.getByText('2 ページ / 1 KB')).toBeVisible();
  await expect(page.locator('main').getByRole('button', { name: '撮る' })).toHaveCount(0);
  await button(page, '戻る').click();
  await expect(page.getByText('選んだ PDF を捨てて戻りますか')).toBeVisible();
  await button(page, '捨てて戻る').click();
  await expect(button(page, '編集')).toBeVisible();
  expect((await filesOnDevice(page)).files).toBe(0);
});

test('仕掛けのある PDF を開いても何も動かず、リンクは行き先を見せてから開く', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-162@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  const site = await startOtherSite();
  try {
    const dialogs: string[] = [];
    const requests: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    page.context().on('request', (request) => requests.push(request.url()));
    await addPdf(page, hostile(site.url));
    await openManual(page);
    expect(await redOf(page, '説明書 1 ページ')).toBe(255);
    // 描き終わった後に動くものがないかを、もう 1 度描く間に見る
    await button(page, '拡大').click();
    await expect(page.getByText('150%')).toBeVisible();
    await redOf(page, '説明書 1 ページ');
    expect(dialogs).toEqual([]);
    expect(site.requests).toEqual([]);
    const { origin } = new URL(page.url());
    expect(requests.filter((url) => !url.startsWith(origin) && !url.startsWith('blob:'))).toEqual(
      [],
    );
    await button(page, '戻る').click();

    await addPdf(page, linked([`${site.url}/guide`, 'javascript:alert(1)']), { type: 'その他' });
    await page.getByRole('link', { name: /その他/ }).click();
    const link = page.getByRole('button', { name: /^リンク/ });
    await expect(link).toHaveCount(1);
    await link.click();
    await expect(page.getByText(`${site.url}/guide`)).toBeVisible();
    expect(site.requests).toEqual([]);
    await button(page, 'やめる').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(page.context().pages()).toHaveLength(1);
  } finally {
    await site.stop();
  }
});

test('読むだけで終わらない PDF を開いている間も、画面は動き、戻ると部屋を捨てる', async ({
  page,
}) => {
  await signUp(page, 'e2e-163@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await addPdf(page, endlessLater(), { pages: 2 });
  await openManual(page);
  await redOf(page, '説明書 1 ページ');
  await button(page, '次のページ').click();
  await expect(page.getByText('2 / 2')).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(1);
  await button(page, 'この書類を消す').click();
  await expect(page.getByText('「説明書」を消しますか')).toBeVisible();
  await button(page, 'やめる').click();
  await button(page, '戻る').click();
  await expect(button(page, '編集')).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
  // 描けないページのある書類も、読む画面から消せる
  await openManual(page);
  await button(page, 'この書類を消す').click();
  await pressReady(page, '消す');
  await expect(page.getByRole('heading', { name: '説明書がまだありません' })).toBeVisible();
});

test('設定から、すべてを書き出す。中身は登録したものと同じ', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-164@example.com');
  await add(page, { 製品の名前: '炊飯器', 型番: '=RC-55K' });
  const manual = pages(2);
  await addPdf(page, manual, { pages: 2 });
  await openNewDocument(page);
  await button(page, 'レシート').click();
  await pick(page, await draw(page, { width: 400, height: 300 }));
  await save(page, 1);
  await sent(page);
  await tab(page, '設定').click();
  const license = page.getByRole('link', { name: 'PDF を開く部品などの使用条件' });
  const text = await page.request.get((await license.getAttribute('href')) ?? '');
  expect(text.headers()['content-type']).toContain('text/plain');
  expect(await text.text()).toContain('Apache License');
  await page.getByRole('link', { name: /全部書き出す/ }).click();
  await expect(title(page, '全部書き出す')).toBeVisible();
  await expect(
    page.getByText('ZIP の中身は、暗号化が外れて、だれでも読める形になります'),
  ).toBeVisible();
  const files = await exportedFiles(page, recoveryKey);
  expect([...files.keys()]).toEqual([
    'export.json',
    '自分だけ/products.json',
    '自分だけ/products.csv',
    '自分だけ/炊飯器/説明書.pdf',
    '自分だけ/炊飯器/レシート.jpg',
  ]);
  expect(files.get('自分だけ/炊飯器/説明書.pdf')?.equals(manual)).toBe(true);
  expect(files.get('自分だけ/炊飯器/レシート.jpg')?.subarray(0, 2)).toEqual(
    Buffer.from([0xff, 0xd8]),
  );
  expect(files.get('自分だけ/products.csv')?.toString('utf8')).toContain(`"'=RC-55K"`);
});

test('ほかの人の書類の URL を直接開いても、断られる', async ({ browser, page }) => {
  await signUp(page, 'e2e-165@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  const registered = page.waitForRequest(
    (request) => request.method() === 'PUT' && request.url().includes('/chunks/'),
  );
  await addPdf(page, pages(1));
  const chunk = new URL((await registered).url()).pathname;
  await sent(page);
  await openManual(page);
  await redOf(page, '説明書 1 ページ');
  const { pathname } = new URL(page.url());
  const own = await page.request.get(chunk);
  expect(own.status()).toBe(200);
  expect(own.headers()).toMatchObject({
    'content-type': 'application/octet-stream',
    'content-disposition': 'attachment',
    'x-content-type-options': 'nosniff',
  });

  const context = await browser.newContext();
  const stranger = await context.newPage();
  await signUp(stranger, 'e2e-166@example.com');
  expect((await stranger.request.get(chunk)).status()).toBe(404);
  await stranger.goto(pathname);
  await expect(title(stranger, 'この記録は見つかりません')).toBeVisible();
  const nobody = await browser.newContext();
  expect((await nobody.request.get(new URL(chunk, page.url()).href)).status()).toBe(401);
});

test('前の版の画面が残した送信待ちの写真を、消さずに引き継ぐ', async ({ page }) => {
  await signUp(page, 'e2e-167@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(button(page, '編集')).toBeVisible();
  await offline(page, true);
  await openNewDocument(page);
  await pick(page, await draw(page, { width: 400, height: 300 }));
  await save(page, 1);
  await page.goto('/icon.svg');
  // 版 3 の DB に作り直す。「端末に置く」の置き場所がない
  await page.evaluate(async () => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(new Error('IndexedDB'));
        };
      });
    const name = 'torisetsu-library';
    const stores = ['vaults', 'products', 'outbox', 'files', 'chunks'];
    const now = await done(indexedDB.open(name));
    const rows = await Promise.all(
      stores.map(async (store) => {
        const objects = now.transaction(store).objectStore(store);
        return Promise.all([done(objects.getAllKeys()), done(objects.getAll())]);
      }),
    );
    now.close();
    await done(indexedDB.deleteDatabase(name));
    const request = indexedDB.open(name, 3);
    request.onupgradeneeded = () => {
      for (const store of stores) request.result.createObjectStore(store);
    };
    const before = await done(request);
    const transaction = before.transaction(stores, 'readwrite');
    for (const [index, [keys, values]] of rows.entries()) {
      for (const [at, key] of keys.entries()) {
        await done(transaction.objectStore(stores[index] ?? '').put(values[at], key));
      }
    }
    before.close();
  });
  await page.goto('/');
  await tab(page, '一覧').click();
  await row(page, '炊飯器').click();
  await expect(page.getByText('写真 1 枚を、まだ送っていません')).toBeVisible();
  await page.getByRole('checkbox', { name: 'この製品の書類を端末に置く' }).click();
  await expect(page.getByText('すべて、この端末にあります。')).toBeVisible();
  await offline(page, false);
  await sent(page);
  await expect(page.getByRole('link', { name: '説明書を開く' })).toBeVisible();
});
