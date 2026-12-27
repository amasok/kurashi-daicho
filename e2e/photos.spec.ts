// 書類の写真: 足す、隠す、送る、見る、消す、戻す。写真はテストの中で描く。製品は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signOut, signUp } from './support/identity.ts';
import {
  add,
  button,
  heldOnDevice,
  openDeleted,
  pressReady,
  row,
  secondDevice,
  sent,
  tab,
  title,
} from './support/library.ts';
import {
  colorsAt,
  draw,
  filesOnDevice,
  heldImages,
  lastImage,
  noise,
  openNewDocument,
  pick,
  save,
  SECRET,
  watchImages,
  withExif,
} from './support/photos.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を、何度か挟む
  test.setTimeout(120_000);
  await watchImages(page);
});

const RED = [255, 0, 0];
const near = (actual: number[] | undefined, expected: number[]) => {
  for (const [index, value] of expected.entries()) {
    expect(Math.abs((actual?.[index] ?? -999) - value)).toBeLessThan(40);
  }
};

async function offline(page: Page, value: boolean): Promise<void> {
  const bar = page.getByText('オフラインです');
  await expect(async () => {
    await page.context().setOffline(!value);
    await page.context().setOffline(value);
    await expect(bar).toHaveCount(value ? 1 : 0, { timeout: 1_000 });
  }).toPass();
}

const openDocument = (page: Page, name: string) => page.getByRole('link', { name }).click();

/** 編集の台の上を、割合で指定して、なぞる */
async function trace(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  const box = await page.getByRole('img', { name: '編集している写真' }).boundingBox();
  if (!box) throw new Error('写真がない');
  const at = ([x, y]: [number, number]) => [box.x + box.width * x, box.y + box.height * y] as const;
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at(to), { steps: 5 });
  await page.mouse.up();
}

test('撮った保証書を隠して切り抜き、もう 1 台で見る。元の情報と隠した画素は残らない', async ({
  browser,
  page,
}) => {
  const email = 'e2e-105@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '炊飯器' });
  await openNewDocument(page);
  await button(page, '保証書').click();
  // 左上の 1/4 が青、その中に隠したい赤。Exif で、右へ 90 度回して見せる
  const photo = withExif(
    await draw(page, {
      width: 1600,
      height: 1200,
      areas: [
        { color: '#0000ff', box: [0, 0, 800, 600] },
        { color: '#ff0000', box: [200, 900, 400, 200] },
      ],
    }),
    6,
  );
  expect(photo.includes(SECRET)).toBe(true);
  await pick(page, photo, { from: 'カメラ' });
  await expect(title(page, '撮った書類')).toBeVisible();
  await button(page, '1 ページ目：保証書 を切り抜く、隠す').click();
  // 回った後は縦長。赤は左上の (0.083〜0.25, 0.125〜0.375) にある
  await expect(page.getByRole('img', { name: '編集している写真' })).toBeVisible();
  await expect(button(page, '隠す')).toHaveAttribute('aria-pressed', 'true');
  await trace(page, [0.07, 0.11], [0.27, 0.39]);
  // 角まで塗る
  await trace(page, [0.93, 0.95], [1, 1]);
  await trace(page, [0.5, 0.5], [0.6, 0.6]);
  await button(page, '1 つ戻す').click();
  await button(page, '切り抜く').click();
  await trace(page, [0, 0], [0.04, 0.05]);
  await fits(page);
  await pressReady(page, 'この写真を使う');
  await save(page, 1);
  await sent(page);

  const second = await secondDevice(await browser.newContext(), email, code, recoveryKey);
  await expect(row(second, '炊飯器')).toBeVisible();
  await watchImages(second);
  await second.reload();
  await row(second, '炊飯器').click();
  await openDocument(second, '保証書');
  const { width, height, colors } = await colorsAt(second, '保証書 1 ページ目', [
    [0.13, 0.2],
    [0.06, 0.1],
    [0.8, 0.2],
    [0.4, 0.7],
    [1, 1],
    [0.52, 0.52],
  ]);
  expect(height).toBeGreaterThan(width);
  near(colors[0], [0, 0, 0]);
  near(colors[1], [0, 0, 0]);
  near(colors[2], [0, 0, 255]);
  near(colors[3], [255, 255, 255]);
  near(colors[4], [0, 0, 0]);
  near(colors[5], [255, 255, 255]);
  const stored = await lastImage(second);
  expect(stored.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  for (const word of [SECRET, 'Exif', 'http://ns.adobe.com']) {
    expect(stored.includes(word)).toBe(false);
  }
  // 赤い画素が、どこにも残っていない
  const reds = await second.getByRole('img', { name: '保証書 1 ページ目' }).evaluate((element) => {
    const image = element as HTMLImageElement;
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context?.drawImage(image, 0, 0);
    const { data } = context?.getImageData(0, 0, canvas.width, canvas.height) ?? { data: [] };
    let count = 0;
    for (let at = 0; at < data.length; at += 4) {
      const [red = 0, green = 0, blue = 0] = [data[at], data[at + 1], data[at + 2]];
      if (red > 80 && green < red / 2 && blue < red / 2) count += 1;
    }
    return count;
  });
  expect(reds).toBe(0);
});

test('受け付けないファイルを、展開する前に断り、画面は動き続ける', async ({ page }) => {
  await signUp(page, 'e2e-106@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await openNewDocument(page);
  const good = await draw(page, { width: 400, height: 300 });
  const huge = await draw(page, { width: 10, height: 10, type: 'image/png' });
  huge.writeUInt32BE(60_000, 16);
  huge.writeUInt32BE(60_000, 20);
  const unsupported = 'この形式は使えません。JPEG か PNG の写真を選んでください。';
  const ftyp = Buffer.from('\0\0\0\x14ftypheic\0\0\0\0mif1', 'latin1');
  const ispe = Buffer.from(
    '\0\0\0\x38meta\0\0\0\0\0\0\0\x2ciprp\0\0\0\x24ipco\0\0\0\x14ispe\0\0\0\0\0\0\x01\0\0\0\x01\0\0\0\0\x08free',
    'latin1',
  );
  const cases: [name: string, photo: Buffer, extension: string, message: string][] = [
    ['HTML', Buffer.from('<!doctype html><script>alert(1)</script>'), 'jpg', unsupported],
    [
      'SVG',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
      'png',
      unsupported,
    ],
    ['巨大', huge, 'png', '写真が大きすぎます'],
    [
      '壊れた JPEG',
      // 画素の始まりの手前で切れている
      good.subarray(0, good.indexOf(Buffer.from([0xff, 0xda]))),
      'jpg',
      '写真を開けませんでした',
    ],
    ['HEIC', Buffer.concat([ftyp, ispe]), 'heic', 'HEIC の写真を開けません'],
  ];
  for (const [name, photo, extension, message] of cases) {
    await test.step(name, async () => {
      await pick(page, photo, { extension });
      await expect(page.getByRole('alert').getByText(message)).toBeVisible();
    });
  }
  expect((await heldImages(page)).images).toBe(0);
  // PNG も JPEG にする
  await pick(page, await draw(page, { width: 400, height: 300, type: 'image/png' }), {
    extension: 'png',
  });
  await expect(page.getByRole('alert').getByText(/写真/)).toHaveCount(0);
  await expect(page.getByRole('img', { name: '1 ページ目：説明書' })).toBeVisible();
  expect((await lastImage(page)).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  // 保存せずに戻ろうとしたら、確かめる
  await button(page, '戻る').click();
  await expect(page.getByText('撮った写真を捨てて戻りますか')).toBeVisible();
  await button(page, '捨てて戻る').click();
  await expect(button(page, '編集')).toBeVisible();
  expect((await filesOnDevice(page)).files).toBe(0);
});

test('電波がない所で撮った写真を、開き直してから送り、ログアウトで消す', async ({
  browser,
  page,
}) => {
  const email = 'e2e-107@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '炊飯器' });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(button(page, '編集')).toBeVisible();
  await offline(page, true);
  await openNewDocument(page);
  await button(page, 'レシート').click();
  const photo = (color: string) =>
    draw(page, { width: 600, height: 800, areas: [{ color, box: [0, 0, 600, 400] }] });
  await pick(page, [await photo('#ff0000'), await photo('#00ff00')]);
  await expect(page.getByRole('img', { name: '2 ページ目：レシート' })).toBeVisible();
  await page.getByLabel('書類の名前').fill('ひみつの領収書');
  await save(page, 2);
  await expect(page.getByText('写真 2 枚を、まだ送っていません')).toBeVisible();
  await page.reload();
  await expect(page.getByText('写真 2 枚を、まだ送っていません')).toBeVisible();
  await openDocument(page, 'ひみつの領収書');
  near((await colorsAt(page, 'ひみつの領収書 1 ページ目', [[0.5, 0.2]])).colors[0], RED);
  const shown = await lastImage(page);
  await button(page, '次のページ').click();
  near((await colorsAt(page, 'ひみつの領収書 2 ページ目', [[0.5, 0.2]])).colors[0], [0, 255, 0]);
  await expect(page.getByText('2 / 2')).toBeVisible();
  // 端末には、暗号文だけがある
  const { files, text } = await filesOnDevice(page);
  expect(files).toBe(2);
  expect(text).not.toContain(shown.subarray(200, 240).toString('latin1'));
  expect((await heldOnDevice(page)).text).not.toContain('ひみつ');
  await button(page, '戻る').click();
  await offline(page, false);
  await expect(page.getByText('枚を、まだ送っていません')).toHaveCount(0);

  const second = await secondDevice(await browser.newContext(), email, code, recoveryKey);
  await row(second, '炊飯器').click();
  await openDocument(second, 'ひみつの領収書');
  near((await colorsAt(second, 'ひみつの領収書 1 ページ目', [[0.5, 0.2]])).colors[0], RED);

  await tab(page, '設定').click();
  await expect(page.getByText('写真と PDF は 5,000 個のうち 2 個')).toBeVisible();
  await signOut(page);
  await expect.poll(async () => (await filesOnDevice(page)).chunks).toBe(0);
});

test('製品の写真が一覧に出て、もう 1 台の一覧ではファイルを取りに行かない', async ({
  browser,
  page,
}) => {
  const email = 'e2e-108@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '炊飯器' });
  await page.getByRole('link', { name: /製品の写真を付ける/ }).click();
  const areas = [{ color: '#ff0000', box: [0, 0, 3000, 2000] as [number, number, number, number] }];
  await pick(page, await draw(page, { width: 3000, height: 2000, areas }));
  await expect(page.getByRole('img', { name: '製品の写真' })).toBeVisible();
  await pressReady(page, 'この写真を使う');
  await expect(button(page, '編集')).toBeVisible();
  const { width, height, colors } = await colorsAt(page, '製品の写真', [[0.5, 0.5]]);
  expect([width, height]).toEqual([2560, 1707]);
  near(colors[0], RED);
  await sent(page);

  const phone = await browser.newContext();
  const second = await secondDevice(phone, email, code, recoveryKey);
  const requests: string[] = [];
  second.on('request', (request) => requests.push(request.url()));
  const small = second.locator('.items .photo img');
  await expect(small).toBeVisible();
  expect(
    await small.evaluate((image) =>
      Math.max((image as HTMLImageElement).naturalWidth, (image as HTMLImageElement).naturalHeight),
    ),
  ).toBe(128);
  expect(requests.filter((url) => url.includes('/files/'))).toEqual([]);
  await row(second, '炊飯器').click();
  await expect(second.getByRole('img', { name: '製品の写真' })).toBeVisible();

  // 書類を消すと、写真も絵に戻る。戻すと、ふつうの書類になる
  await openDocument(second, '製品の写真 1 ページ');
  await pressReady(second, 'この書類を消す');
  await pressReady(second, '消す');
  await expect(second.getByRole('link', { name: /製品の写真を付ける/ })).toBeVisible();
  await expect(second.locator('.product-picture svg')).toBeVisible();
  await sent(second);
  await openDeleted(second);
  await pressReady(second, '炊飯器の製品の写真 を戻す');
  await expect(second.getByText('「炊飯器の製品の写真」を戻しました。')).toBeVisible();

  // もう一度消して、すぐに完全に消す
  await tab(second, '一覧').click();
  await row(second, '炊飯器').click();
  await openDocument(second, '製品の写真 1 ページ');
  await pressReady(second, 'この書類を消す');
  await pressReady(second, '消す');
  await openDeleted(second);
  await pressReady(second, '炊飯器の製品の写真 を完全に消す');
  await pressReady(second, '完全に消す');
  await expect(second.getByText('「炊飯器の製品の写真」を完全に消しました。')).toBeVisible();
  await expect(second.getByText('いまは何もありません。')).toBeVisible();
});

test('前の版の画面が残した送信待ちを、消さずに引き継ぐ', async ({ page }) => {
  await signUp(page, 'e2e-109@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(button(page, '編集')).toBeVisible();
  await offline(page, true);
  await pressReady(page, '編集');
  await page.getByLabel('型番').fill('RC-55K');
  await pressReady(page, '保存する');
  await expect(button(page, '編集')).toBeVisible();
  await page.goto('/icon.svg');
  // 版 2 の DB に作り直す。ファイルの置き場所も、送信待ちの `files` もない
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
    const stores = ['vaults', 'products', 'outbox'];
    const now = await done(indexedDB.open(name));
    const rows = await Promise.all(
      stores.map(async (store) => {
        const objects = now.transaction(store).objectStore(store);
        return Promise.all([done(objects.getAllKeys()), done(objects.getAll())]);
      }),
    );
    now.close();
    await done(indexedDB.deleteDatabase(name));
    const request = indexedDB.open(name, 2);
    request.onupgradeneeded = () => {
      for (const store of stores) request.result.createObjectStore(store);
    };
    const before = await done(request);
    const transaction = before.transaction(stores, 'readwrite');
    for (const [index, [keys, values]] of rows.entries()) {
      for (const [at, key] of keys.entries()) {
        const value = values[at] as { pending?: { files?: unknown } };
        delete value.pending?.files;
        await done(transaction.objectStore(stores[index] ?? '').put(value, key));
      }
    }
    before.close();
  });
  await page.goto('/');
  await expect(row(page, '炊飯器 RC-55K')).toBeVisible();
  expect((await heldOnDevice(page)).unsent).toBe(1);
  // そのまま写真も足せる
  await row(page, '炊飯器').click();
  await openNewDocument(page);
  await pick(page, await draw(page, { width: 400, height: 300 }));
  await save(page, 1);
  expect(await filesOnDevice(page)).toMatchObject({ files: 1, chunks: 1 });
  await offline(page, false);
  await sent(page);
  await expect(row(page, '炊飯器 RC-55K')).toBeVisible();
  await expect(page.getByRole('link', { name: '説明書を開く' })).toBeVisible();
});

test('空きがないときは、保存できないと伝え、送信待ちと製品を失わない', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await page.goto('/icon.svg');
  const { origin } = new URL(page.url());
  await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 6_000_000 });
  await signUp(page, 'e2e-110@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  const small = await draw(page, { width: 400, height: 300 });
  await page.route('**/api/library/vaults/*/files', (route) => route.abort());
  await openNewDocument(page);
  await pick(page, small);
  await save(page, 1);
  expect(await filesOnDevice(page)).toMatchObject({ files: 1 });
  await openNewDocument(page);
  const large = await noise(page, 2560, 1920);
  await pick(page, [large, large, large, large]);
  await expect(page.locator('.photos img')).toHaveCount(4, { timeout: 30_000 });
  await pressReady(page, '4 ページを保存する');
  await expect(page.getByText('保存できていません。')).toBeVisible({ timeout: 30_000 });
  // 撮ったものは、画面に残っている。途中まで置いた分は消えている
  await expect(page.locator('.photos img')).toHaveCount(4);
  expect(await filesOnDevice(page)).toMatchObject({ files: 1 });
  expect(await heldOnDevice(page)).toMatchObject({ products: 1, unsent: 1 });
  await button(page, '戻る').click();
  await button(page, '捨てて戻る').click();
  await page.unroute('**/api/library/vaults/*/files');
  await page.reload();
  await sent(page);
  await expect(page.getByRole('link', { name: '説明書を開く' })).toBeVisible();
});

test('10 枚続けて足しても、広げた画像とキャンバスを残さない', async ({ page }) => {
  await signUp(page, 'e2e-111@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await openNewDocument(page);
  const photo = await draw(page, { width: 3000, height: 2000 });
  for (let count = 1; count <= 10; count += 1) {
    await pick(page, photo, { from: 'カメラ' });
    await expect(page.locator('.photos img')).toHaveCount(count);
  }
  // テストが描くのに使ったキャンバスが 1 つ残っている
  expect(await heldImages(page)).toEqual({ images: 0, most: 1, canvases: 1, urls: 10 });
  await save(page, 10);
  await expect(page.getByRole('link', { name: '説明書を開く' })).toBeVisible();
  expect((await heldImages(page)).urls).toBe(0);
  await sent(page);
});

test('なぞらなくても、キーボードだけで隠せる。作り直している間は戻れない', async ({ page }) => {
  await signUp(page, 'e2e-118@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await openNewDocument(page);
  await pick(page, await draw(page, { width: 1000, height: 1000 }));
  await pressReady(page, '1 ページ目：説明書 を切り抜く、隠す');
  await expect(page.getByRole('img', { name: '編集している写真' })).toBeVisible();
  await button(page, '四角を足す').press('Enter');
  const cover = button(page, '隠す四角 1');
  await expect(cover).toBeFocused();
  // 真ん中 (0.4〜0.6) から、左へ 0.2、右下を下へ 0.2
  for (let count = 0; count < 10; count += 1) await page.keyboard.press('ArrowLeft');
  for (let count = 0; count < 10; count += 1) await page.keyboard.press('Shift+ArrowDown');
  await expect(cover).toBeFocused();
  await fits(page);

  // 作り直しを、途中で止めておく
  await page.evaluate(() => {
    const toBlob = Reflect.get(HTMLCanvasElement.prototype, 'toBlob') as (
      ...args: unknown[]
    ) => void;
    const waiting: (() => void)[] = [];
    HTMLCanvasElement.prototype.toBlob = function (...args: unknown[]) {
      waiting.push(() => {
        toBlob.apply(this, args);
      });
    };
    Object.assign(window, {
      finishPhotos: () => {
        HTMLCanvasElement.prototype.toBlob = toBlob;
        for (const work of waiting) work();
      },
    });
  });
  await button(page, 'この写真を使う').press('Enter');
  await expect(button(page, '写真を作っています')).toHaveAttribute('aria-disabled', 'true');
  await button(page, '戻る').press('Enter');
  await button(page, '1 つ戻す').press('Enter');
  await expect(title(page, '切り抜く、隠す')).toBeVisible();
  await expect(cover).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { finishPhotos: () => void }).finishPhotos();
  });
  await expect(title(page, '撮った書類')).toBeVisible();
  const { colors } = await colorsAt(page, '1 ページ目：説明書', [
    [0.3, 0.5],
    [0.3, 0.75],
    [0.5, 0.5],
    [0.3, 0.9],
  ]);
  near(colors[0], [0, 0, 0]);
  near(colors[1], [0, 0, 0]);
  near(colors[2], [255, 255, 255]);
  near(colors[3], [255, 255, 255]);
});

test('まとめて選んだうちの 1 枚が開けなくても、残りを足す', async ({ page }) => {
  await signUp(page, 'e2e-119@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await openNewDocument(page);
  const photo = await draw(page, { width: 3000, height: 2000 });
  await pick(page, [photo, Buffer.from('<!doctype html>'), photo]);
  await expect(page.getByRole('alert').getByText('1 枚は足せませんでした。')).toBeVisible();
  await expect(page.locator('.photos img')).toHaveCount(2);
  // 並べるのは小さい写真。保存するのは大きいまま
  const small = await colorsAt(page, '1 ページ目：説明書', []);
  expect(Math.max(small.width, small.height)).toBe(640);
  await save(page, 2);
  await openDocument(page, '説明書');
  const { width } = await colorsAt(page, '説明書 1 ページ目', []);
  expect(width).toBe(2560);
  await button(page, '拡大').click();
  await page.getByRole('region', { name: '拡大した写真' }).focus();
  await expect(page.getByRole('region', { name: '拡大した写真' })).toBeFocused();
});
