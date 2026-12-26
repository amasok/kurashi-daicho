import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  enterByEmail,
  fits,
  heading,
  HOME,
  noteRecoveryKey,
  press,
  register,
  signOut,
  signUp,
  unlockWithRecoveryKey,
} from './support/identity.ts';

const PRODUCTS = '**/api/library/vaults/*/products**';
/** 開いてから中身が出るまでに、登録と鍵の計算を挟むものがある */
const SLOW = 60_000;

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const tab = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const row = (page: Page, name: string) => page.getByRole('link', { name });
const title = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });

/** つながりを確かめ終わって、押せるようになってから押す */
async function pressReady(page: Page, name: string): Promise<void> {
  await expect(button(page, name)).toHaveAttribute('aria-disabled', 'false');
  await button(page, name).click();
}

async function fill(page: Page, fields: Record<string, string>): Promise<void> {
  for (const [label, value] of Object.entries(fields)) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
}

/** 一覧から登録し、製品の画面まで進む */
async function add(page: Page, fields: Record<string, string>): Promise<void> {
  await pressReady(page, '登録');
  await fill(page, fields);
  await pressReady(page, '保存する');
  await expect(title(page, fields['製品の名前'] ?? '')).toBeVisible();
}

async function remove(page: Page): Promise<void> {
  await pressReady(page, 'この製品を消す');
  await pressReady(page, '消す');
  await expect(page.getByText('を消しました')).toBeVisible();
}

async function openDeleted(page: Page): Promise<void> {
  await tab(page, '設定').click();
  await page.getByRole('link', { name: /消したもの/ }).click();
  await expect(title(page, '消したもの')).toBeVisible();
}

/** 同じ人の、2 台目の端末 */
async function secondDevice(context: BrowserContext, email: string, first: string, key: string) {
  const page = await context.newPage();
  await page.goto('/');
  await enterByEmail(page, email, first);
  await unlockWithRecoveryKey(page, key);
  return page;
}

/** 端末の控えに置いてあるもの。バイト列は、文字として読む */
function heldOnDevice(page: Page): Promise<{ vaults: number; products: number; text: string }> {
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
    const names = (await indexedDB.databases()).map(({ name }) => name);
    if (!names.includes('torisetsu-library')) return { vaults: 0, products: 0, text: '' };
    const database = await done(indexedDB.open('torisetsu-library'));
    const transaction = database.transaction(['vaults', 'products']);
    const [vaults, products] = await Promise.all([
      done(transaction.objectStore('vaults').getAll()),
      done(transaction.objectStore('products').getAll()),
    ]);
    database.close();
    const text = JSON.stringify([vaults, products], (_name, value: unknown) =>
      value instanceof Uint8Array ? new TextDecoder().decode(value) : value,
    );
    return { vaults: vaults.length, products: products.length, text };
  });
}

test('登録・編集・削除・完全な削除が、もう 1 台に伝わる', async ({ browser, page }) => {
  test.setTimeout(SLOW);
  const email = 'e2e-30@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '炊飯器', メーカー: 'ミナト電機' });

  const phone = await browser.newContext();
  const other = await secondDevice(phone, email, code, recoveryKey);
  await row(other, '炊飯器').click();
  await pressReady(other, '編集');
  await fill(other, { 型番: 'RC-55K' });
  await pressReady(other, '保存する');
  await expect(other.getByText('ミナト電機 RC-55K').last()).toBeVisible();

  await page.reload();
  await expect(page.getByText('ミナト電機 RC-55K')).toBeVisible();
  await remove(page);
  await expect(row(page, '炊飯器')).toHaveCount(0);

  // 完全に消そうとしている間に、もう 1 台が戻して直す
  await openDeleted(page);
  await pressReady(page, '炊飯器 RC-55K を完全に消す');
  await other.reload();
  await expect(title(other, 'この製品は消してあります')).toBeVisible();
  await openDeleted(other);
  await pressReady(other, '炊飯器 RC-55K を戻す');
  await expect(other.getByText('「炊飯器」を戻しました')).toBeVisible();
  await pressReady(page, '完全に消す');
  await expect(page.getByText('ほかの端末で変わっていました')).toBeVisible();
  await tab(page, '一覧').click();
  await expect(row(page, '炊飯器 RC-55K')).toBeVisible();

  await row(page, '炊飯器 RC-55K').click();
  await remove(page);
  await openDeleted(page);
  await pressReady(page, '炊飯器 RC-55K を完全に消す');
  await pressReady(page, '完全に消す');
  await expect(page.getByText('「炊飯器」を完全に消しました')).toBeVisible();
  await expect(page.getByText('いまは何もありません')).toBeVisible();
  await other.reload();
  await expect(other.getByText('いまは何もありません')).toBeVisible();
  await tab(other, '一覧').click();
  await expect(heading(other, HOME)).toBeVisible();
  await phone.close();
});

test('電波を切っても見られる。中身は、端末にもサーバーにも平文で残らない', async ({
  context,
  page,
}) => {
  test.setTimeout(SLOW);
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/products')) {
      const body = request.postData() ?? '';
      const { record = '' } = JSON.parse(body || '{}') as { record?: string };
      sent.push(request.url(), body, Buffer.from(record, 'base64').toString());
    }
  });
  await signUp(page, 'e2e-43@example.com');
  await add(page, { 製品の名前: '炊飯器', メーカー: 'ミナト電機', 型番: 'RC-55K' });
  const secret = /炊飯器|ミナト電機|RC-55K|warranties/;
  expect(sent.filter((text) => text.includes('writeId'))).toHaveLength(1);
  expect(sent.join()).not.toMatch(secret);
  await expect.poll(async () => (await heldOnDevice(page)).products).toBe(1);
  const held = await heldOnDevice(page);
  expect(held.text).toContain('version');
  expect(held.text).not.toMatch(secret);
  expect(page.url()).not.toMatch(/RC-55K/);
  const places = await page.evaluate(async () => {
    const responses = await Promise.all(
      (await caches.keys()).map(async (key) => (await caches.open(key)).keys()),
    );
    return [
      JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), history.state]),
      ...responses.flat().map(({ url }) => url),
    ];
  });
  expect(places.join()).not.toMatch(/炊飯器|RC-55K|\/api\//);

  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(title(page, '炊飯器')).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('オフラインです')).toBeVisible();
  await expect(title(page, '炊飯器')).toBeVisible();
  await expect(button(page, '編集')).toHaveAttribute('aria-disabled', 'true');
  await expect(button(page, 'この製品を消す')).toHaveAttribute('aria-disabled', 'true');
  await tab(page, '一覧').click();
  await page.getByRole('link', { name: 'さがす' }).click();
  await page.getByRole('searchbox').fill('ｒｃ５５');
  await expect(page.getByText('1 件')).toBeVisible();
  await expect(row(page, '炊飯器 RC-55K')).toBeVisible();
});

test('控えは、覚えない端末には置かず、ログアウトと、違うアカウントで消える', async ({ page }) => {
  test.setTimeout(SLOW);
  const [first, second] = ['e2e-44@example.com', 'e2e-45@example.com'];
  await signUp(page, first, { remember: false });
  await add(page, { 製品の名前: '花子の炊飯器' });
  expect(await heldOnDevice(page)).toMatchObject({ vaults: 0, products: 0 });
  await signOut(page);

  const { recoveryKey, code } = await signUp(page, second);
  await expect(page.getByText('花子の炊飯器')).toHaveCount(0);
  await add(page, { 製品の名前: '太郎の炊飯器' });
  await expect.poll(async () => (await heldOnDevice(page)).products).toBe(1);
  await signOut(page);
  await expect.poll(() => heldOnDevice(page)).toMatchObject({ vaults: 0, products: 0 });

  await enterByEmail(page, second, code);
  await unlockWithRecoveryKey(page, recoveryKey);
  await expect(row(page, '太郎の炊飯器')).toBeVisible();
  await expect.poll(async () => (await heldOnDevice(page)).products).toBe(1);

  // ログインが切れた後に、違うアカウントで入る
  await page.context().clearCookies();
  await page.reload();
  await expect(row(page, '太郎の炊飯器')).toBeVisible();
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await enterByEmail(page, 'e2e-46@example.com');
  await noteRecoveryKey(page);
  await expect(page.getByText('別のアカウントの鍵が残っています')).toBeVisible();
  // まだ、やめられる
  expect(await heldOnDevice(page)).toMatchObject({ products: 1 });
  await register(page);
  await expect(page.getByText('太郎の炊飯器')).toHaveCount(0);
  expect(await heldOnDevice(page)).toMatchObject({ vaults: 1, products: 0 });
});

test('名前に HTML を入れても動かない', async ({ page }) => {
  const name = '<img src=x onerror="document.title=1"><b>炊飯器</b>';
  await signUp(page, 'e2e-47@example.com');
  await add(page, { 製品の名前: name, メーカー: '<script>document.title=1</script>' });
  await tab(page, '一覧').click();
  await expect(row(page, name)).toBeVisible();
  await expect(page.locator('img[src="x"], b')).toHaveCount(0);
  await expect(page).toHaveTitle('トリセツ');
});

test('直している間に変わっていたら、入力を残して伝え、新しい内容を見てから保存できる', async ({
  context,
  page,
}) => {
  test.setTimeout(SLOW);
  await signUp(page, 'e2e-48@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await pressReady(page, '編集');
  await fill(page, { 製品の名前: '台所の炊飯器' });

  const other = await context.newPage();
  await other.goto(page.url());
  await fill(other, { メーカー: 'ミナト電機' });
  await pressReady(other, '保存する');
  await expect(title(other, '炊飯器')).toBeVisible();

  await pressReady(page, '保存する');
  await expect(title(page, 'ほかの端末で変わっていました')).toBeFocused();
  await expect(page.getByLabel('製品の名前')).toHaveValue('台所の炊飯器');
  await expect(page.locator('.changes')).toContainText('ミナト電機');
  await fill(page, { メーカー: 'ミナト電機' });
  await pressReady(page, '保存する');
  await expect(title(page, '台所の炊飯器')).toBeVisible();
  await expect(page.getByText('ミナト電機').last()).toBeVisible();
});

test('保存の応答が届かなくても、もう一度押せば 1 つだけ登録される', async ({ page }) => {
  await signUp(page, 'e2e-49@example.com');
  await pressReady(page, '登録');
  await fill(page, { 製品の名前: '炊飯器' });
  await page.route(
    PRODUCTS,
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await pressReady(page, '保存する');
  await expect(page.getByText('つながりませんでした')).toBeVisible();
  await expect(page.getByLabel('製品の名前')).toHaveValue('炊飯器');
  await pressReady(page, '保存する');
  await expect(title(page, '炊飯器')).toBeVisible();
  await page.reload();
  await expect(title(page, '炊飯器')).toBeVisible();
  await tab(page, '一覧').click();
  await expect(row(page, '炊飯器')).toHaveCount(1);
});

test('保存したら前の画面に戻り、待つ間に移った画面からは引き戻さない', async ({ page }) => {
  test.setTimeout(SLOW);
  await signUp(page, 'e2e-76@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await pressReady(page, '編集');
  await fill(page, { 型番: 'RC-55K' });
  await pressReady(page, '保存する');
  await expect(page.getByText('RC-55K').last()).toBeVisible();
  await button(page, '戻る').click();
  await expect(title(page, '一覧')).toBeAttached();
  expect(new URL(page.url()).pathname).toBe('/');

  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(PRODUCTS, async (route) => {
    if (route.request().method() === 'PUT') await held;
    await route.continue();
  });
  await pressReady(page, '登録');
  await fill(page, { 製品の名前: '洗濯機' });
  await pressReady(page, '保存する');
  await button(page, '戻る').click();
  await pressReady(page, '登録');
  await fill(page, { 製品の名前: '加湿器' });
  const saved = page.waitForResponse((response) => response.request().method() === 'PUT');
  answer();
  await saved;
  // 広い画面では、横の一覧で、書けたことが分かる
  await expect(row(page, '洗濯機')).toBeVisible();
  await expect(page.getByLabel('製品の名前')).toHaveValue('加湿器');
});

test('入力中にログインが切れても、別のタブでログインすれば、続けて保存できる', async ({
  context,
  page,
}) => {
  test.setTimeout(SLOW);
  const email = 'e2e-77@example.com';
  const { code } = await signUp(page, email);
  await pressReady(page, '登録');
  await fill(page, { 製品の名前: '炊飯器' });
  await context.clearCookies();
  await pressReady(page, '保存する');
  await expect(page.getByText('ここでログインすると、入力は消えます')).toBeVisible();

  const other = await context.newPage();
  await other.goto('/');
  await other.getByRole('button', { name: 'ログイン', exact: true }).click();
  await enterByEmail(other, email, code);
  await expect(heading(other, HOME)).toBeVisible();
  await expect(page.getByLabel('製品の名前')).toHaveValue('炊飯器');
  await pressReady(page, '保存する');
  await expect(title(page, '炊飯器')).toBeVisible();
});

test('読めない変更がある製品の編集を直接開いても、消したとは言わない', async ({ page }) => {
  await signUp(page, 'e2e-78@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  const id = page.url().split('/').at(-1);
  await page.route(PRODUCTS, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as object;
    const record = Buffer.alloc(66, 1).toString('base64url');
    const state = { id, version: 9, change: 99, changedAt: 1, keyVersion: 1, deletedAt: null };
    await route.fulfill({ response, json: { ...body, products: [{ ...state, record }] } });
  });
  await page.reload();
  await expect(page.getByText('まだ読めない変更があります')).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.goto(`${page.url()}/edit`);
  await expect(title(page, 'いまは直せません')).toBeVisible();
  await expect(page.getByText('まだ読めない変更があります')).toBeVisible();
  await expect(page.getByText('消してあります')).toHaveCount(0);
});

test('製品の機能が切のときは「準備中」だけを出し、ログアウトはできる', async ({ page }) => {
  await page.route(PRODUCTS, (route) =>
    route.fulfill({ status: 404, json: { error: 'not_found' } }),
  );
  await page.goto('/');
  await enterByEmail(page, 'e2e-50@example.com');
  await noteRecoveryKey(page);
  await press(page, '登録する');
  await press(page, 'あとで作る');
  await expect(title(page, '準備中')).toBeVisible();
  await expect(button(page, '登録')).toHaveCount(0);
  await expect(tab(page, '期限')).toHaveCount(0);
  await page.goto('/products/new');
  await expect(title(page, '準備中')).toBeVisible();
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await tab(page, '設定').click();
  await expect(page.getByText('消したもの')).toHaveCount(0);
  await signOut(page);
});

for (const [timezoneId, email] of [
  ['Pacific/Honolulu', 'e2e-66@example.com'],
  ['Pacific/Kiritimati', 'e2e-67@example.com'],
] as const) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId });

    test('日付は、時差の影響を受けない', async ({ page }) => {
      await signUp(page, email);
      await pressReady(page, '登録');
      await fill(page, { 製品の名前: '炊飯器', 購入日: '2096-03-14' });
      await page.getByLabel('保証の長さ').selectOption('1 年');
      await expect(page.getByText('保証は 2097年3月13日 まで')).toBeVisible();
      await pressReady(page, '保存する');
      await expect(page.locator('.facts').getByText('2096年3月14日')).toBeVisible();
      await expect(page.locator('.facts').getByText('2097年3月13日')).toBeVisible();
      await pressReady(page, '編集');
      await expect(page.getByLabel('購入日')).toHaveValue('2096-03-14');
    });
  });
}

test('どの幅でも、横にはみ出さない', async ({ page }) => {
  test.setTimeout(SLOW);
  await signUp(page, 'e2e-68@example.com');
  // 折り返す所のない、長い名前
  const long = { 製品の名前: 'W'.repeat(100), メーカー: 'M'.repeat(100), 型番: '9'.repeat(100) };
  await add(page, long);
  const product = new URL(page.url()).pathname;
  await pressReady(page, '編集');
  await button(page, '延長保証を足す').click();
  await page.getByLabel('長さ', { exact: true }).selectOption('終わりの日を入れる');
  const soon = await page.evaluate(() => new Date(Date.now() + 5 * 864e5).toISOString());
  await fill(page, { 保証の終わりの日: soon.slice(0, 10) });
  await page.getByLabel('保証の長さ').selectOption('終わりの日を入れる');
  await page.getByLabel('保証の終わりの日').first().fill('2099-12-31');
  await pressReady(page, '保存する');
  await expect(page.getByRole('heading', { name: '保証', exact: true })).toBeVisible();

  const paths = ['/', '/search', '/deadlines', product, `${product}/edit`, '/settings'];
  for (const width of [320, 390, 800, 1040, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    for (const path of paths) {
      await page.goto(path);
      await expect(
        path.endsWith('/edit') ? page.getByLabel('型番') : tab(page, '一覧'),
      ).toBeVisible();
      if (path === '/search') await page.getByRole('searchbox').fill('w');
      if (!path.startsWith('/settings')) {
        await expect(page.locator('.picture').first()).toBeVisible();
      }
      await fits(page);
      // 中で切れているものもない
      const cut = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.list-pane, .detail-pane, .field, .soon, .items a'))
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .map(({ className }) => className),
      );
      expect(cut, `${String(width)} ${path}`).toEqual([]);
    }
  }
  await page.goto(product);
  await remove(page);
  await openDeleted(page);
  await page.setViewportSize({ width: 320, height: 700 });
  await fits(page);
});

test('キーボードだけで、登録して、さがして、消せる', async ({ page }) => {
  test.setTimeout(SLOW);
  await page.setViewportSize({ width: 320, height: 568 });
  await signUp(page, 'e2e-69@example.com');
  const { keyboard } = page;
  const tabTo = async (
    role: 'button' | 'textbox' | 'searchbox' | 'link',
    name: string | RegExp,
  ) => {
    const target = page.getByRole(role, { name });
    await expect(target).not.toHaveAttribute('aria-disabled', 'true');
    for (let count = 0; count < 20; count++) {
      if (await target.evaluate((element) => element === document.activeElement)) return;
      await keyboard.press('Tab');
    }
    await expect(target).toBeFocused();
  };

  await tabTo('button', '自分で登録する');
  await keyboard.press('Enter');
  await expect(title(page, '製品の入力')).toBeFocused();
  // 名前がなければ、その欄に戻る
  await tabTo('button', '保存する');
  await keyboard.press('Enter');
  const name = page.getByLabel('製品の名前');
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(name).toHaveAccessibleDescription('製品の名前を入れてください。');
  await keyboard.type('炊飯器');
  await keyboard.press('Enter');
  await expect(title(page, '炊飯器')).toBeFocused();

  await tabTo('button', '戻る');
  await keyboard.press('Enter');
  await expect(title(page, '一覧')).toBeFocused();
  await tabTo('link', 'さがす');
  await keyboard.press('Enter');
  await expect(page.getByRole('searchbox')).toBeFocused();
  await keyboard.type('すいはん');
  await expect(page.getByRole('status').filter({ hasText: '0 件' })).toBeVisible();
  for (let count = 0; count < 4; count++) await keyboard.press('Backspace');
  await keyboard.type('飯');
  await tabTo('link', /炊飯器/);
  await keyboard.press('Enter');
  await expect(title(page, '炊飯器')).toBeFocused();

  await tabTo('button', 'この製品を消す');
  await keyboard.press('Enter');
  await expect(page.getByText('この製品を消しますか')).toBeFocused();
  await tabTo('button', 'やめる');
  await keyboard.press('Enter');
  await expect(button(page, 'この製品を消す')).toBeFocused();
  await keyboard.press('Enter');
  await tabTo('button', '消す');
  await keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'を消しました' })).toBeVisible();
  await expect(heading(page, HOME)).toBeFocused();
});
