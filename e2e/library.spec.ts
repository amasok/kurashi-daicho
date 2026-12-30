import { expect, test } from '@playwright/test';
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
import {
  add,
  button,
  fill,
  heldOnDevice,
  openDeleted,
  openDetails,
  pressReady,
  PRODUCTS,
  remove,
  row,
  secondDevice,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

/** 開いてから中身が出るまでに、登録と鍵の計算を挟むものがある */
const SLOW = 60_000;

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
  await sent(other);

  await page.reload();
  await expect(page.getByText('ミナト電機 RC-55K')).toBeVisible();
  await remove(page);
  await expect(row(page, '炊飯器')).toHaveCount(0);

  // 完全に消そうとしている間に、もう 1 台が戻して直す
  await openDeleted(page);
  // 送り終わると行が作り直され、開いた確認が閉じる
  await sent(page);
  await pressReady(page, '炊飯器 RC-55K を完全に消す');
  await other.reload();
  await expect(title(other, 'この製品は消してあります')).toBeVisible();
  await openDeleted(other);
  await pressReady(other, '炊飯器 RC-55K を戻す');
  await expect(other.getByText('「炊飯器」を戻しました')).toBeVisible();
  // 戻すと「消したもの」から行ごと消えるので、まだ送っていない印は一覧で見る
  await tab(other, '一覧').click();
  await expect(row(other, '炊飯器 RC-55K')).toBeVisible();
  await sent(other);
  await pressReady(page, '完全に消す');
  await expect(page.getByText('ほかで変わっていました')).toBeVisible();
  await tab(page, '一覧').click();
  await expect(row(page, '炊飯器 RC-55K')).toBeVisible();

  await row(page, '炊飯器 RC-55K').click();
  await remove(page);
  await openDeleted(page);
  await sent(page);
  await pressReady(page, '炊飯器 RC-55K を完全に消す');
  await pressReady(page, '完全に消す');
  await expect(page.getByText('「炊飯器」を完全に消しました')).toBeVisible();
  await expect(page.getByText('いまは何もありません')).toBeVisible();
  await openDeleted(other);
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
  await tab(page, '一覧').click();
  await page.getByRole('searchbox').fill('ｒｃ５５');
  await expect(page.getByText('1 件見つかりました')).toBeVisible();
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
  await tab(page, '一覧').click();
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
  await expect(page).toHaveTitle('くらし台帳（開発）');
});

test('直している間に変わっていたら、別の項目はまとめ、同じ項目は選んでもらう', async ({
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
  await fill(other, { 製品の名前: '新しい炊飯器', メーカー: 'ミナト電機' });
  await pressReady(other, '保存する');
  await expect(title(other, '新しい炊飯器')).toBeVisible();
  // 送り終わる前に選び始めると、送り終わったときに選び直しになる
  await sent(other);

  await pressReady(page, '保存する');
  await expect(heading(page, '台所の炊飯器の「製品の名前」は')).toBeFocused();
  // やめて直し直しても、入力は残っている
  await button(page, '戻る').click();
  await expect(page.getByLabel('製品の名前')).toHaveValue('台所の炊飯器');
  await pressReady(page, '保存する');
  const mine = page.getByRole('radio', { name: '台所の炊飯器' });
  // 送り終わった知らせが、このタブに遅れて届いたときは、人と同じように選び直す
  await expect(async () => {
    if (await mine.isVisible()) {
      await mine.check({ timeout: 1_000 });
      await button(page, 'これを残す').click({ timeout: 1_000 });
    }
    await expect(title(page, '台所の炊飯器')).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(page.getByText('ミナト電機').last()).toBeVisible();
  // 開いているほかのタブにも、読み直さずに伝わる
  await expect(title(other, '台所の炊飯器')).toBeVisible();
});

test('保存の応答が届かなくても、送り直して 1 つだけ登録される', async ({ page }) => {
  test.setTimeout(SLOW);
  await signUp(page, 'e2e-49@example.com');
  await startNew(page);
  await fill(page, { 製品の名前: '炊飯器' });
  let lost: () => void = () => undefined;
  const lostAnswer = new Promise<void>((resolve) => {
    lost = resolve;
  });
  await page.route(
    PRODUCTS,
    async (route) => {
      await route.fetch();
      await route.abort();
      lost();
    },
    { times: 1 },
  );
  await pressReady(page, '保存する');
  await expect(title(page, '炊飯器')).toBeVisible();
  await expect(page.locator('.waiting').last()).toBeVisible();
  // 送る前に読み直すと、読み直した後の送信のほうで応答が消え、次に送るまで待つことになる
  await lostAnswer;
  await page.reload();
  await sent(page);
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
  await expect(tab(page, '期限')).toHaveAttribute('aria-current', 'page');
  expect(new URL(page.url()).pathname).toBe('/');
  await tab(page, '一覧').click();

  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(PRODUCTS, async (route) => {
    if (route.request().method() === 'PUT') await held;
    await route.continue();
  });
  await startNew(page);
  await fill(page, { 製品の名前: '洗濯機' });
  await pressReady(page, '保存する');
  await button(page, '戻る').click();
  await startNew(page);
  await fill(page, { 製品の名前: '加湿器' });
  const saved = page.waitForResponse((response) => response.request().method() === 'PUT');
  answer();
  await saved;
  // 広い画面では、横の一覧で、書けたことが分かる
  await sent(page);
  await expect(row(page, '洗濯機')).toBeVisible();
  await expect(page.getByLabel('製品の名前')).toHaveValue('加湿器');
});

test('ログインが切れても登録でき、別のタブでログインすれば送る', async ({ context, page }) => {
  test.setTimeout(SLOW);
  const email = 'e2e-77@example.com';
  const { code } = await signUp(page, email);
  await startNew(page);
  await fill(page, { 製品の名前: '炊飯器' });
  await context.clearCookies();
  await pressReady(page, '保存する');
  await expect(title(page, '炊飯器')).toBeVisible();
  // 送って断られたら、画面を開き直さなくても「ログイン」を出す
  await expect(page.getByText('ログインが切れています')).toBeVisible();
  await expect(page.locator('.waiting').first()).toHaveText('ログインすると送ります');

  const other = await context.newPage();
  await other.goto('/');
  await other.getByRole('button', { name: 'ログイン', exact: true }).click();
  await enterByEmail(other, email, code);
  await tab(other, '一覧').click();
  await expect(row(other, '炊飯器')).toBeVisible();
  await sent(other);
  await sent(page);
  await expect(page.getByText('ログインが切れています')).toHaveCount(0);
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
  await expect(tab(page, '一覧')).toHaveCount(0);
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
      await startNew(page);
      await openDetails(page);
      await fill(page, { 製品の名前: '炊飯器', 購入日: '2096-03-14' });
      await page.getByLabel('保証の長さ').selectOption('1 年');
      await expect(page.getByText('保証は 2097年3月13日 まで')).toBeVisible();
      await pressReady(page, '保存する');
      await expect(page.locator('.facts').getByText('2096年3月14日')).toBeVisible();
      await expect(page.locator('.deadline').getByText('2097年3月13日')).toBeVisible();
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
  await button(page, '保証を足す').click();
  await page.getByLabel('保証の名前').fill('W'.repeat(40));
  await page.getByLabel('長さ', { exact: true }).selectOption('終わりの日を入れる');
  const soon = await page.evaluate(() => new Date(Date.now() + 5 * 864e5).toISOString());
  await fill(page, { 保証の終わりの日: soon.slice(0, 10) });
  await button(page, '保証を足す').click();
  await page.getByLabel('長さ', { exact: true }).last().selectOption('終わりの日を入れる');
  await page.getByLabel('保証の終わりの日').last().fill('2099-12-31');
  await pressReady(page, '保存する');
  // 保証の期限は、保証のまとまりだけに出る
  await expect(page.locator('.deadline')).toHaveCount(2);

  const paths = ['/', '/list', product, `${product}/edit`, '/settings'];
  for (const width of [320, 390, 800, 1040, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    for (const path of paths) {
      await page.goto(path);
      await expect(
        path.endsWith('/edit') ? page.getByLabel('型番', { exact: true }) : tab(page, '一覧'),
      ).toBeVisible();
      if (path === '/list') await page.getByRole('searchbox').fill('w');
      if (!path.startsWith('/settings')) {
        await expect(page.locator('.picture').first()).toBeVisible();
      }
      await fits(page);
      // 中で切れているものもない
      const cut = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.list-pane, .detail-pane, .field, .next, .items a'))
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
  await expect(title(page, '何を登録しますか')).toBeFocused();
  await tabTo('button', /^製品/);
  await keyboard.press('Enter');
  await expect(title(page, '製品を登録')).toBeFocused();
  // 名前がなければ、その欄に戻る
  await tabTo('button', '保存する');
  await keyboard.press('Enter');
  const name = page.getByLabel('製品の名前');
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(name).toHaveAccessibleDescription('名前を入れてください。');
  await keyboard.type('炊飯器');
  await keyboard.press('Enter');
  await expect(title(page, '炊飯器')).toBeFocused();

  await tabTo('button', '戻る');
  await keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await tabTo('searchbox', '探す');
  await expect(page.getByRole('searchbox')).toBeFocused();
  await keyboard.type('すいはん');
  await expect(page.getByRole('status').filter({ hasText: '見つかりません' })).toBeVisible();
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
  await expect(heading(page, HOME)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
});
