// 呼び名・メモ・購入価格・手放した日と、一覧の並び。製品は架空のもの
import { expect, type Page, test } from '@playwright/test';
import {
  enterByEmail,
  fits,
  heading,
  signOut,
  signUp,
  unlockWithRecoveryKey,
} from './support/identity.ts';
import {
  add,
  button,
  fill,
  heldOnDevice,
  openDetails,
  pressReady,
  row,
  secondDevice,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(() => {
  // 登録と鍵の計算を挟む
  test.setTimeout(90_000);
});

const order = (page: Page) => page.getByRole('combobox', { name: '並び' });

async function dispose(page: Page): Promise<void> {
  await pressReady(page, '手放した');
  await pressReady(page, '手放したものに移す');
  await expect(page.getByText('手放したものに移しました')).toBeFocused();
}

test('くわしく入れたものが、もう 1 台と検索に出て、平文では残らない', async ({ browser, page }) => {
  const email = 'e2e-98@example.com';
  const bodies: string[] = [];
  page.on('request', (request) => {
    if (!request.url().includes('/products') || request.method() !== 'PUT') return;
    const body = request.postData() ?? '';
    const { record } = JSON.parse(body) as { record: string };
    bodies.push(request.url(), body, Buffer.from(record, 'base64').toString());
  });
  const { recoveryKey, code } = await signUp(page, email);
  await startNew(page);
  await expect(page.getByLabel('呼び名')).toBeHidden();
  await openDetails(page);
  const note = '<img src=x onerror="document.title=1">\nリモコンは引き出し';
  await fill(page, {
    製品の名前: 'エアコン',
    型番: 'AC-20',
    呼び名: '<b>寝室</b>のエアコン',
    購入価格: '12.80',
    メモ: note,
  });
  await button(page, 'くわしく入れる').click();
  await expect(page.getByLabel('購入価格')).toBeHidden();
  // 読めない価格は、閉じていても、開いてその欄に戻す
  await pressReady(page, '保存する');
  const price = page.getByLabel('購入価格');
  await expect(price).toBeFocused();
  await expect(price).toHaveAccessibleDescription(/数字だけで入れてください。.*税込み/);
  await price.fill('￥１２８，０００');
  await page.getByLabel('メモ').fill('あ'.repeat(2001));
  await pressReady(page, '保存する');
  await expect(page.getByLabel('メモ')).toBeFocused();
  await expect(page.getByText('2,001 / 2,000 文字')).toBeVisible();
  await page.getByLabel('メモ').fill(note);
  await pressReady(page, '保存する');

  await expect(title(page, '<b>寝室</b>のエアコン')).toBeVisible();
  await expect(page.locator('.facts')).toContainText('128,000円');
  await expect(page.locator('.written')).toHaveText(note, { useInnerText: true });
  await sent(page);
  await expect(page.locator('img[src="x"], b')).toHaveCount(0);
  await expect(page).toHaveTitle('くらし台帳（開発）');
  const secret = /寝室|リモコン|128000|onerror|nickname/;
  expect(bodies.length).toBeGreaterThan(0);
  expect(bodies.join()).not.toMatch(secret);
  await expect.poll(async () => (await heldOnDevice(page)).products).toBe(1);
  expect((await heldOnDevice(page)).text).not.toMatch(secret);

  const phone = await browser.newContext();
  const other = await secondDevice(phone, email, code, recoveryKey);
  await expect(row(other, 'のエアコン')).toContainText('エアコン AC-20');
  await other.getByRole('searchbox').fill('りもこん');
  await row(other, 'のエアコン').click();
  await pressReady(other, '編集');
  // もう入っているので、開いている
  await expect(other.getByLabel('購入価格')).toHaveValue('128,000');
  await expect(other.getByLabel('メモ')).toHaveValue(note);
  await phone.close();
});

test('手放したものは、一覧と期限から外れ、検索に印が付き、いつでも戻せる', async ({ page }) => {
  await signUp(page, 'e2e-99@example.com');
  await startNew(page);
  await openDetails(page);
  await fill(page, { 製品の名前: '加湿器', 購入日: '2096-03-14' });
  await page.getByLabel('保証の長さ').selectOption('1 年');
  await pressReady(page, '保存する');
  await expect(title(page, '加湿器')).toBeVisible();
  await sent(page);

  // キーボードだけで、日付を入れて移す
  await expect(button(page, '手放した')).toHaveAttribute('aria-disabled', 'false');
  await button(page, '手放した').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('ふだんの一覧と期限から外します')).toBeFocused();
  const date = page.getByLabel('手放した日');
  const today = await page.evaluate(() => new Date().toLocaleDateString('sv-SE'));
  await expect(date).toHaveValue(today);
  await date.fill('');
  await pressReady(page, '手放したものに移す');
  await expect(date).toBeFocused();
  await expect(date).toHaveAccessibleDescription(/今日までの日付で入れてください/);
  await date.fill('2026-11-03');
  await button(page, '手放したものに移す').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('手放したものに移しました')).toBeFocused();
  await expect(page.getByText('2026年11月3日に手放しました')).toBeVisible();
  await expect(page.locator('.stamp')).toHaveCount(0);
  await sent(page);

  await tab(page, '期限').click();
  await expect(page.getByText('いま使っているものはありません')).toBeVisible();
  await tab(page, '一覧').click();
  await expect(title(page, 'いま使っているものはありません')).toBeVisible();
  const disposed = page.getByRole('region', { name: '手放したもの' });
  await expect(row(page, '加湿器')).toHaveCount(1);
  await expect(disposed).toContainText('加湿器');
  await page.getByRole('searchbox').fill('加湿');
  await expect(row(page, '加湿器')).toContainText('2026年11月3日に手放した');
  await row(page, '加湿器').click();
  await pressReady(page, '一覧に戻す');
  await expect(page.getByText('一覧に戻しました')).toBeFocused();
  await expect(page.locator('.stamp').last()).toBeVisible();
  await sent(page);
  await tab(page, '一覧').click();
  await expect(row(page, '加湿器')).toBeVisible();
  await expect(disposed).toHaveCount(0);
});

test('買った順は年ごとに数を出し、選んだ並びは、ログアウトまで残る', async ({ page }) => {
  const email = 'e2e-100@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  for (const [name, date] of [
    ['炊飯器', '2025-12-31'],
    ['加湿器', '2026-01-01'],
    ['洗濯機', '2026-05-01'],
    ['本棚', ''],
  ] as const) {
    await add(page, { 製品の名前: name, 購入日: date });
    await tab(page, '一覧').click();
  }
  await expect(order(page)).toHaveValue('deadline');
  await order(page).selectOption('買った順');
  const headings = page.locator('.year h2');
  const expected = ['2026年 2 件', '2025年 1 件', '購入日なし 1 件'];
  await expect(headings).toHaveText(expected);
  await expect(page.locator('.items strong')).toHaveText(['洗濯機', '加湿器', '炊飯器', '本棚']);
  await expect.poll(async () => (await heldOnDevice(page)).text).toContain('"order":"purchase"');
  await page.reload();
  await expect(headings).toHaveText(expected);
  await expect(order(page)).toHaveValue('purchase');
  // 受け取った後にも残っている
  await add(page, { 製品の名前: '電気ケトル' });
  await page.reload();
  await tab(page, '一覧').click();
  await expect(order(page)).toHaveValue('purchase');

  await signOut(page);
  await expect.poll(async () => (await heldOnDevice(page)).vaults).toBe(0);
  await enterByEmail(page, email, code);
  await unlockWithRecoveryKey(page, recoveryKey);
  await tab(page, '一覧').click();
  await expect(row(page, '本棚')).toBeVisible();
  await expect(order(page)).toHaveValue('deadline');
});

test('2 台で別々に直したメモと価格は、読める文で選べる', async ({ browser, page }) => {
  const email = 'e2e-101@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '炊飯器' });
  const phone = await browser.newContext();
  const other = await secondDevice(phone, email, code, recoveryKey);
  await row(other, '炊飯器').click();
  await pressReady(page, '編集');
  await fill(page, { 購入価格: '9800', メモ: '自分のメモ\n2 行目' });

  await pressReady(other, '編集');
  await fill(other, { 購入価格: '12800', メモ: 'もう 1 台のメモ' });
  await pressReady(other, '保存する');
  await expect(title(other, '炊飯器')).toBeVisible();
  await sent(other);
  await dispose(other);
  await sent(other);

  await pressReady(page, '保存する');
  await page.getByRole('link', { name: '残すほうを選ぶ' }).click();
  await expect(heading(page, '炊飯器の「購入価格」は')).toBeFocused();
  await expect(page.getByRole('radio', { name: '9,800円' })).toBeChecked();
  await page.getByRole('radio', { name: '12,800円' }).check();
  await pressReady(page, 'これを残す');
  await expect(heading(page, '炊飯器の「メモ」は')).toBeFocused();
  await page.setViewportSize({ width: 320, height: 700 });
  await fits(page);
  await pressReady(page, 'これを残す');
  await expect(page.locator('.facts')).toContainText('12,800円');
  await expect(page.getByText('に手放しました')).toBeVisible();
  await expect(page.locator('.written')).toHaveText('自分のメモ\n2 行目', { useInnerText: true });
  await sent(page);
  await phone.close();
});

for (const [timezoneId, email] of [
  ['Pacific/Honolulu', 'e2e-102@example.com'],
  ['Pacific/Kiritimati', 'e2e-103@example.com'],
] as const) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId });

    test('手放した日と買った年は、時差の影響を受けない', async ({ page }) => {
      await signUp(page, email);
      await add(page, { 製品の名前: '炊飯器', 購入日: '2026-01-01' });
      await tab(page, '一覧').click();
      await order(page).selectOption('買った順');
      await expect(page.locator('.year h2')).toHaveText(['2026年 1 件']);
      await row(page, '炊飯器').click();
      await pressReady(page, '手放した');
      const today = await page.evaluate(() => new Date().toLocaleDateString('sv-SE'));
      await expect(page.getByLabel('手放した日')).toHaveValue(today);
      await page.getByLabel('手放した日').fill('2026-03-01');
      await pressReady(page, '手放したものに移す');
      await expect(page.getByText('2026年3月1日に手放しました')).toBeVisible();
      await page.reload();
      await expect(page.getByText('2026年3月1日に手放しました')).toBeVisible();
    });
  });
}

test('長い呼び名とメモでも、どの幅でも横にはみ出さない', async ({ page }) => {
  await signUp(page, 'e2e-104@example.com');
  await startNew(page);
  await openDetails(page);
  await fill(page, {
    製品の名前: 'W'.repeat(100),
    購入日: '2026-03-14',
    呼び名: 'M'.repeat(100),
    購入価格: '999,999,999',
    メモ: `${'9'.repeat(500)}\n${'長いメモ。'.repeat(50)}`,
  });
  await pressReady(page, '保存する');
  await expect(title(page, 'M'.repeat(100))).toBeVisible();
  await sent(page);
  const product = new URL(page.url()).pathname;
  const check = async (paths: readonly string[], isDisposed = false) => {
    for (const width of [320, 390, 800, 1040, 1280]) {
      await page.setViewportSize({ width, height: 700 });
      for (const path of paths) {
        await page.goto(path);
        if (path === '/list' && isDisposed) await page.getByRole('searchbox').fill('9999');
        await expect(page.locator('.picture').first()).toBeVisible();
        if (path === product) await expect(page.locator('.written')).toBeVisible();
        await fits(page);
        const cut = await page.evaluate(() =>
          Array.from(document.querySelectorAll('.list-pane, .detail-pane, .field, .items a, .note'))
            .filter((element) => element.scrollWidth > element.clientWidth + 1)
            .map(({ className }) => className),
        );
        expect(cut, `${String(width)} ${path}`).toEqual([]);
      }
    }
  };
  await page.goto('/list');
  await order(page).selectOption('買った順');
  await check(['/list', product, `${product}/edit`]);
  await page.goto(product);
  await pressReady(page, '手放した');
  await page.setViewportSize({ width: 320, height: 700 });
  await fits(page);
  await pressReady(page, '手放したものに移す');
  // 移し終わる前に、別の画面を開き直さない
  await expect(page.getByText('手放したものに移しました')).toBeFocused();
  await sent(page);
  await check(['/list', product], true);
});

test('設置場所を入れると、詳しい画面と検索に出て、次の登録で候補になる', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signUp(page, 'e2e-366@example.com');
  const long = `2階のLONG${'W'.repeat(80)}`;
  await add(page, { 製品の名前: '架空の冷蔵庫', 設置場所: 'キッチン' });
  await expect(page.locator('.facts')).toContainText('設置場所キッチン');
  await fits(page);

  await tab(page, '一覧').click();
  await startNew(page);
  await openDetails(page);
  const place = page.getByLabel('設置場所', { exact: true });
  const offered = () =>
    place.evaluate((input: HTMLInputElement) =>
      [...(input.list?.options ?? [])].map(({ value }) => value),
    );
  expect(await offered()).toEqual(['キッチン']);
  await fill(page, { 製品の名前: '架空のエアコン', 設置場所: long });
  await fits(page);
  await pressReady(page, '保存する');
  await expect(page.locator('.facts')).toContainText(long);
  await fits(page);
  await sent(page);

  await tab(page, '一覧').click();
  await page.getByRole('searchbox').fill('きっちん');
  await expect(row(page, '架空の冷蔵庫')).toBeVisible();
  await expect(row(page, '架空のエアコン')).toHaveCount(0);
  await row(page, '架空の冷蔵庫').click();
  await pressReady(page, '編集');
  expect((await offered()).sort()).toEqual([long, 'キッチン'].sort());
  await place.fill('');
  await pressReady(page, '保存する');
  await expect(title(page, '架空の冷蔵庫')).toBeVisible();
  await expect(page.locator('.facts')).toHaveCount(0);
});
