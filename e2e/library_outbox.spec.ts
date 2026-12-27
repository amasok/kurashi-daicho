// まだ送っていない変更: 送信待ち、変更の重なり、ログアウトなどで消える前の確かめ。製品は架空のもの
import { readFile } from 'node:fs/promises';
import { type Browser, expect, type Page, test } from '@playwright/test';
import {
  ENTRY,
  enterByEmail,
  fits,
  heading,
  HOME,
  noteRecoveryKey,
  openSecurity,
  press,
  signUp,
  skipPasskey,
  unlockWithRecoveryKey,
} from './support/identity.ts';
import {
  add,
  button,
  enter,
  fill,
  heldOnDevice,
  openDeleted,
  pressReady,
  remove,
  row,
  secondDevice,
  sent,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(() => {
  // 登録と鍵の計算を、何度か挟む
  test.setTimeout(90_000);
});

const UNSENT = 'まだ送っていない変更';
const mark = (page: Page) => page.locator('.waiting').last();

async function edit(page: Page, fields: Record<string, string>): Promise<void> {
  await pressReady(page, '編集');
  await fill(page, fields);
  await pressReady(page, '保存する');
  await expect(button(page, '編集')).toBeVisible();
}

/** 起動の確かめの途中で切れた知らせは使われないので、画面に出るまで、切り直す */
async function offline(page: Page, value: boolean): Promise<void> {
  const bar = page.getByText('オフラインです');
  await expect(async () => {
    await page.context().setOffline(!value);
    await page.context().setOffline(value);
    await expect(bar).toHaveCount(value ? 1 : 0, { timeout: 1_000 });
  }).toPass();
}

/** 書き出したファイルの中身 */
async function exported(page: Page): Promise<string> {
  const download = page.waitForEvent('download');
  await press(page, 'ファイルに書き出す');
  const text = await readFile(await (await download).path(), 'utf8');
  await expect(page.getByText('件を書き出しました')).toBeVisible();
  return text;
}

async function twoDevices(browser: Browser, page: Page, email: string) {
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '炊飯器' });
  const phone = await browser.newContext();
  const other = await secondDevice(phone, email, code, recoveryKey);
  await row(other, '炊飯器').click();
  return { other, phone, recoveryKey, code };
}

test('電波を切ったまま、登録・編集・削除・戻すができ、つながったら送る', async ({
  browser,
  page,
}) => {
  const email = 'e2e-79@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(heading(page, HOME)).toBeVisible();
  await offline(page, true);
  await enter(page, { 製品の名前: '電気ケトル' });
  await expect(mark(page)).toHaveText('つながったら送ります');
  await edit(page, { メーカー: 'ミナト電機' });
  await tab(page, '一覧').click();
  await enter(page, { 製品の名前: '加湿器' });
  await remove(page);
  await expect(page.getByText(`${UNSENT}が 2 件あります`)).toBeVisible();

  // 閉じても残り、端末には暗号文だけを置く
  await page.reload();
  await expect(row(page, '電気ケトル')).toBeVisible();
  await expect(mark(page)).toHaveText('つながったら送ります');
  const held = await heldOnDevice(page);
  expect(held.unsent).toBe(2);
  expect(held.text).not.toMatch(/ケトル|加湿器|ミナト/);
  await openDeleted(page);
  await pressReady(page, '加湿器 を戻す');
  await expect(page.getByText('「加湿器」を戻しました')).toBeVisible();

  await offline(page, false);
  await tab(page, '一覧').click();
  await sent(page);
  await expect.poll(async () => (await heldOnDevice(page)).unsent).toBe(0);
  const phone = await browser.newContext();
  const other = await secondDevice(phone, email, code, recoveryKey);
  await expect(row(other, '電気ケトル')).toHaveCount(1);
  await expect(row(other, '加湿器')).toHaveCount(1);
  await row(other, '電気ケトル').click();
  await expect(other.getByText('ミナト電機').last()).toBeVisible();
  await phone.close();
});

test('2 台で同じ項目を直したら選んでもらい、別の項目はまとめる', async ({ browser, page }) => {
  const { other, phone } = await twoDevices(browser, page, 'e2e-80@example.com');
  await offline(page, true);
  await edit(page, { 型番: 'RC-55K', 購入日: '2026-03-14' });
  await edit(other, { 型番: 'RC-55KS', メーカー: 'ミナト電機' });
  await sent(other);

  await offline(page, false);
  await expect(mark(page)).toHaveText('変更が重なりました');
  await expect(page.getByText('確かめてほしい変更が 1 件あります')).toBeVisible();
  await page.getByRole('link', { name: '残すほうを選ぶ' }).click();
  await expect(heading(page, '炊飯器の「型番」はどちらが正しいですか')).toBeFocused();
  await expect(page.getByRole('radio', { name: 'RC-55K この端末、今日' })).toBeChecked();
  await page.setViewportSize({ width: 320, height: 700 });
  await fits(page);
  await page.getByRole('radio', { name: 'RC-55KS' }).check();
  await pressReady(page, 'これを残す');
  await expect(page.locator('.facts')).toContainText('2026年3月14日');
  await sent(page);
  await expect(page.getByText('ミナト電機').last()).toBeVisible();
  await expect(page.getByText('RC-55KS').last()).toBeVisible();

  await other.reload();
  await expect(other.locator('.facts')).toContainText('2026年3月14日');
  await expect(other.getByText('RC-55KS').last()).toBeVisible();
  await phone.close();
});

test('消した製品をほかの端末で直していたら、聞いてから決める', async ({ browser, page }) => {
  const { other, phone } = await twoDevices(browser, page, 'e2e-81@example.com');
  await offline(page, true);
  await remove(page);
  await edit(other, { 型番: 'RC-55K' });
  await sent(other);
  await offline(page, false);
  await page.getByRole('link', { name: '見る', exact: true }).click();
  await expect(title(page, UNSENT)).toBeVisible();
  await row(page, '炊飯器').click();
  await expect(heading(page, '残しますか、消しますか')).toBeVisible();
  await page.getByRole('radio', { name: '残す' }).check();
  await pressReady(page, 'これを残す');
  await expect(page.getByText('すべて送りました')).toBeVisible();
  await tab(page, '一覧').click();
  await expect(row(page, '炊飯器 RC-55K')).toBeVisible();
  await sent(page);
  await phone.close();
});

test('ログアウトの前に、送る・書き出す・捨てる・やめるを選べる', async ({ page }) => {
  const email = 'e2e-82@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '炊飯器' });
  // 送る要求だけが届かない
  await page.route('**/api/library/vaults/*/products/*', (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue(),
  );
  await edit(page, { 型番: 'RC-55K' });
  await tab(page, '設定').click();
  await press(page, 'ログアウト');
  await expect(page.getByText(`${UNSENT}が 1 件あります`).last()).toBeVisible();
  await button(page, 'やめる').click();
  await expect(button(page, 'ログアウト')).toBeVisible();
  expect((await heldOnDevice(page)).unsent).toBe(1);

  await press(page, 'ログアウト');
  await pressReady(page, '送ってからログアウト');
  await expect(page.getByText('1 件は送れませんでした')).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await pressReady(page, '送ってからログアウト');
  await expect(heading(page, ENTRY)).toBeVisible();

  await enterByEmail(page, email, code);
  await unlockWithRecoveryKey(page, recoveryKey);
  await expect(row(page, '炊飯器 RC-55K')).toBeVisible();
  await row(page, '炊飯器 RC-55K').click();
  await expect(button(page, '編集')).toHaveAttribute('aria-disabled', 'false');
  await offline(page, true);
  await edit(page, { 型番: 'RC-99' });
  await tab(page, '設定').click();
  await press(page, 'ログアウト');
  await expect(button(page, '送ってからログアウト')).toHaveCount(0);
  await expect(page.getByText('書き出したファイルは、暗号化されていません')).toBeVisible();
  expect(await exported(page)).toContain('RC-99');
  await pressReady(page, '書き出したので、ログアウト');
  await expect(heading(page, ENTRY)).toBeVisible();
  await expect(page.getByText('続きから送ります')).toHaveCount(0);
  await expect.poll(() => heldOnDevice(page)).toMatchObject({ vaults: 0, products: 0, unsent: 0 });
});

test('端末を外されたら、書き出すか捨てるかを選ぶまで残す', async ({ browser, page }) => {
  const { other, phone, recoveryKey } = await twoDevices(browser, page, 'e2e-83@example.com');
  await offline(other, true);
  await edit(other, { 型番: 'RC-55K' });
  await openSecurity(page);
  await page.getByRole('button', { name: /を外す$/ }).click();
  await page.getByRole('button', { name: '復旧キーで開く' }).click();
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
  await expect(page.getByText('端末を外しました')).toBeVisible();

  await other.context().setOffline(false);
  await expect(other.getByText('ほかの端末から外されました')).toBeVisible();
  await expect(heading(other, `${UNSENT}が1 件あります`)).toBeVisible();
  expect(await heldOnDevice(other)).toMatchObject({ products: 0, unsent: 1 });
  // 読み直しても、選ぶまで残る
  await other.reload();
  expect(await exported(other)).toContain('RC-55K');
  await pressReady(other, '端末から消して続ける');
  await pressReady(other, '消す');
  await expect(heading(other, ENTRY)).toBeVisible();
  expect((await heldOnDevice(other)).unsent).toBe(0);
  await phone.close();
});

test('違うアカウントで続ける前に確かめ、やめれば元のまま残る', async ({ page }) => {
  await signUp(page, 'e2e-84@example.com');
  await add(page, { 製品の名前: '花子の炊飯器' });
  await row(page, '花子の炊飯器').click();
  await offline(page, true);
  await edit(page, { 型番: 'RC-55K' });
  await page.context().clearCookies();
  await offline(page, false);
  await expect(page.getByText('ログインが切れています')).toBeVisible();
  await expect(page.getByText('ログインすると送ります').first()).toBeVisible();
  await button(page, 'ログイン').click();
  const code = await enterByEmail(page, 'e2e-85@example.com');
  await expect(heading(page, `${UNSENT}が1 件あります`)).toBeVisible();
  await pressReady(page, 'ログインをやめる');
  await expect(heading(page, ENTRY)).toBeVisible();
  await expect(page.getByText('続きから送ります')).toBeVisible();
  expect((await heldOnDevice(page)).unsent).toBe(1);

  await enterByEmail(page, 'e2e-85@example.com', code);
  expect(await exported(page)).toContain('花子の炊飯器');
  await pressReady(page, '端末から消して続ける');
  await pressReady(page, '消す');
  await noteRecoveryKey(page);
  await press(page, '登録する');
  await skipPasskey(page);
  await expect(page.getByText('花子の炊飯器')).toHaveCount(0);
  expect(await heldOnDevice(page)).toMatchObject({ vaults: 1, products: 0, unsent: 0 });
});

test('前の版の端末のデータ (送信待ちがない形) を、消さずに引き継ぐ', async ({ page }) => {
  await signUp(page, 'e2e-86@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await expect.poll(async () => (await heldOnDevice(page)).products).toBe(1);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.goto('/icon.svg');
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
    const stores = ['vaults', 'products'];
    const now = await done(indexedDB.open(name));
    const rows = await Promise.all(
      stores.map(async (store) => {
        const objects = now.transaction(store).objectStore(store);
        return Promise.all([done(objects.getAllKeys()), done(objects.getAll())]);
      }),
    );
    now.close();
    await done(indexedDB.deleteDatabase(name));
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      for (const store of stores) request.result.createObjectStore(store);
    };
    const before = await done(request);
    const transaction = before.transaction(stores, 'readwrite');
    for (const [index, [keys, values]] of rows.entries()) {
      const objects = transaction.objectStore(stores[index] ?? '');
      await Promise.all(keys.map((key, at) => done(objects.put(values[at], key))));
    }
    before.close();
  });
  await page.context().setOffline(true);
  await page.goto('/');
  await expect(row(page, '炊飯器')).toBeVisible();
  await row(page, '炊飯器').click();
  await edit(page, { 型番: 'RC-55K' });
  expect(await heldOnDevice(page)).toMatchObject({ products: 1, unsent: 1 });
  await offline(page, false);
  await sent(page);
  await expect(page.getByText('RC-55K').last()).toBeVisible();
});

test('使わないときに鍵を閉じたら、残っている件数を入口で伝え、開くと続きから送る', async ({
  page,
}) => {
  await page.clock.install();
  const email = 'e2e-87@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await openSecurity(page);
  await page.getByLabel('使わないときは鍵を閉じる').check();
  await expect(page.getByLabel('使わないときは鍵を閉じる')).toBeChecked();
  await tab(page, '一覧').click();
  await offline(page, true);
  await enter(page, { 製品の名前: '炊飯器' });
  await page.clock.fastForward('25:00:00');
  await expect(page.getByText('この端末には鍵がない')).toBeVisible();
  await expect(page.getByText('炊飯器')).toHaveCount(0);
  await page.context().setOffline(false);
  await expect(page.getByText(`${UNSENT}が 1 件あります`)).toBeVisible();
  await enterByEmail(page, email, code);
  await unlockWithRecoveryKey(page, recoveryKey);
  await expect(row(page, '炊飯器')).toBeVisible();
  await sent(page);
});

test('覚えない端末では、つながっているときだけ登録でき、残っていれば消えると伝える', async ({
  page,
}) => {
  await signUp(page, 'e2e-88@example.com', { remember: false });
  await page.route('**/api/library/vaults/*/products/*', (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue(),
  );
  await enter(page, { 製品の名前: '炊飯器' });
  expect(await heldOnDevice(page)).toMatchObject({ vaults: 0, products: 0, unsent: 0 });
  await offline(page, true);
  await expect(button(page, '編集')).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('link', { name: 'くわしく' }).click();
  await expect(page.getByText('送り終わる前に画面を閉じると、消えます')).toBeVisible();
  await page.context().setOffline(false);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await expect(page.getByText('すべて送りました')).toBeVisible({ timeout: 30_000 });
});
