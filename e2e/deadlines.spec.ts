// 期限・一覧・検索・下のメニュー。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, press, signUp } from './support/identity.ts';
import {
  add,
  fill,
  openDetails,
  pressReady,
  row,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

/** 画面のエラーを集める。ログインする前の 401 は数えないように、ログインの後に呼ぶ */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/** どの幅でもはみ出さないことを確かめ、DEADLINE_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const size = page.viewportSize();
  for (const width of [320, 390, 1200]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.list-pane, .next, .items a, .list-header, .tabs a'))
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(({ className }) => className),
    );
    expect(cut, `${name} ${String(width)}`).toEqual([]);
    const directory = process.env.DEADLINE_SHOTS;
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
  if (size) await page.setViewportSize(size);
}

/** `look` が幅を戻した直後は、欄が作り直されて、入れた字が消えることがある。残るまで入れ直す */
const searchFor = (page: Page, words: string) =>
  expect(async () => {
    await page.getByRole('searchbox').fill(words);
    await expect(page.getByRole('heading', { name: /見つかり/ })).toBeVisible({ timeout: 1_000 });
    await expect(page.getByRole('searchbox')).toHaveValue(words, { timeout: 1_000 });
  }).toPass();

/** 今日から、何日か後の日付 */
const dayAfter = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() + count * 864e5).toLocaleDateString('sv-SE'), days);

const filter = (page: Page, group: string) => page.getByRole('group', { name: group });
const band = (page: Page) => page.locator('.next');
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const names = (page: Page) => page.locator('.items strong:not(.days-left)');

async function register(
  page: Page,
  kind: string,
  fields: Record<string, string>,
  vault?: string,
): Promise<void> {
  await tab(page, '期限').click();
  await startNew(page, kind);
  await openDetails(page);
  await fill(page, fields);
  if (vault) await page.getByRole('radio', { name: vault }).check();
  await pressReady(page, '保存する');
  await expect(title(page, fields['名前'] ?? fields['製品の名前'] ?? '')).toBeVisible();
  await sent(page);
}

test('近い期限を混ぜて出し、帯は 1 件だけ。種類で絞れ、どちらの画面からも探せる', async ({
  page,
}) => {
  await signUp(page, 'e2e-122@example.com');
  const errors = watchErrors(page);
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await look(page, '01-empty');

  await add(page, { 製品の名前: '架空の炊飯器', メーカー: 'ミナト電機' });
  await tab(page, '期限').click();
  await expect(page.getByText('まだ期限がありません。「登録」から足せます。')).toBeVisible();
  await look(page, '02-no-deadline');
  await tab(page, '一覧').click();
  await expect(title(page, '一覧')).toBeFocused();
  // 1 種類で、保管庫も 1 つなら、絞るものがない
  await expect(row(page, '架空の炊飯器')).toContainText('製品');
  await expect(page.locator('.filter')).toHaveCount(0);
  await look(page, '03-one-kind');

  const [near, far] = [await dayAfter(page, 20), await dayAfter(page, 60)];
  await register(page, '家', { 名前: '架空の給湯器', 次の点検の日: near });
  await tab(page, '期限').click();
  await expect(band(page)).toContainText('そろそろ手続きが要ります');
  await expect(band(page)).toContainText('架空の給湯器の点検　あと 20 日');
  await expect(names(page)).toHaveCount(0);
  await register(page, '車', { 名前: 'うちの車', 次の車検: await dayAfter(page, -3) });
  await register(page, '人', { 名前: 'あおいのパスポート', 有効期限: await dayAfter(page, 400) });
  await register(page, '契約', { 名前: '架空の動画配信', 金額: '990', 次の更新日: near });
  await tab(page, '期限').click();
  await startNew(page);
  await openDetails(page);
  await fill(page, { 製品の名前: '架空の洗濯機' });
  await page.getByLabel('保証の長さ').selectOption('終わりの日を入れる');
  await fill(page, { 保証の終わりの日: far });
  await pressReady(page, '保存する');
  await expect(title(page, '架空の洗濯機')).toBeVisible();
  await sent(page);

  // 記録を開いている間も、来たほうのメニューのまま
  await expect(tab(page, '期限')).toHaveAttribute('aria-current', 'page');
  await tab(page, '期限').click();
  await expect(band(page)).toHaveCount(1);
  await expect(band(page)).toContainText('うちの車の車検　3 日過ぎ');
  await expect(band(page)).toContainText('ほかに 1 件あります');
  await expect(page.locator('.list h2')).toHaveText(['30 日以内', '半年以内', 'その先']);
  await expect(section(page, '30 日以内')).toContainText('架空の給湯器');
  await expect(section(page, '半年以内')).toContainText('架空の洗濯機');
  await expect(section(page, 'その先')).toContainText('あおいのパスポート');
  // 自動で続くものは、知らせを選ばなければ出さない
  await expect(page.getByText('架空の動画配信')).toHaveCount(0);
  await look(page, '04-deadlines');

  // 期限のないものも、手放していても、種類の名前でも見つかる
  await searchFor(page, '契約');
  await expect(page.getByRole('heading', { name: '1 件見つかりました' })).toBeVisible();
  await row(page, '架空の動画配信').click();
  await page.goBack();
  await expect(page.getByRole('searchbox')).toHaveValue('契約');
  await searchFor(page, '架空の');
  await expect(page.getByRole('heading', { name: '4 件見つかりました' })).toBeVisible();
  await expect(band(page)).toHaveCount(0);
  await look(page, '05-search');
  await searchFor(page, 'ない言葉');
  await expect(page.getByRole('heading', { name: '見つかりません' })).toBeVisible();
  await look(page, '06-not-found');

  await tab(page, '一覧').click();
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await expect(filter(page, '種類').getByRole('button')).toHaveText([
    ...['全部', '製品', '車', '家', '契約', '人'],
  ]);
  await expect(filter(page, '保管庫')).toHaveCount(0);
  await expect(names(page).first()).toHaveText('うちの車');
  await look(page, '07-list');
  await filter(page, '種類').getByRole('button', { name: '製品' }).click();
  await expect(page.getByText('2 件', { exact: true })).toBeVisible();
  await expect(names(page)).toHaveText(['架空の洗濯機', '架空の炊飯器']);
  await look(page, '08-list-of-products');
  // 開いて戻っても、絞ったまま。ほかの種類を登録したら、絞るのをやめる
  await row(page, '架空の炊飯器').click();
  await expect(tab(page, '一覧')).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(names(page)).toHaveCount(2);
  await page.getByRole('searchbox').fill('炊飯器');
  await startNew(page, '契約');
  await fill(page, { 名前: '架空の音楽配信' });
  await pressReady(page, '保存する');
  await expect(title(page, '架空の音楽配信')).toBeVisible();
  await tab(page, '一覧').click();
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await expect(row(page, '架空の音楽配信')).toBeVisible();
  expect(errors).toEqual([]);
});

test('前の道から開いても、いまの画面になる', async ({ page }) => {
  await signUp(page, 'e2e-123@example.com');
  await add(page, { 製品の名前: '架空の炊飯器' });
  for (const [old, now, heading] of [
    ['/deadlines', '/', /くらし台帳/],
    ['/search', '/list', '一覧'],
    ['/disposed', '/list', '一覧'],
  ] as const) {
    await page.goto(old);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeFocused();
    await expect(page.getByRole('searchbox')).toBeVisible();
    await expect(page).toHaveURL(now);
  }
  await expect(page.locator('.tabs a')).toHaveText(['期限', '一覧', '設定']);
});

test('帯に出した記録にも、送っていない印と、開いている印が付く', async ({ page }) => {
  await signUp(page, 'e2e-126@example.com');
  await page.route('**/api/library/vaults/*/products/*', (route) => route.abort());
  await page.setViewportSize({ width: 1200, height: 844 });
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: '架空の車', 次の車検: await dayAfter(page, 20) });
  await pressReady(page, '保存する');
  await expect(title(page, '架空の車')).toBeVisible();
  await expect(band(page)).toHaveAttribute('aria-current', 'page');
  await expect(band(page).locator('.waiting')).toBeVisible();
});

test('保管庫が 2 つあれば絞れ、選んだものと最後に登録した保管庫を、端末に覚える', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-124@example.com');
  const errors = watchErrors(page);
  const near = await dayAfter(page, 20);
  await register(page, '車', { 名前: '自分の車', 次の車検: near });
  await tab(page, '設定').click();
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await page.getByLabel('保管庫の名前').fill('みどり家');
  await page.getByLabel('あなたの名前').fill('あおい');
  await press(page, '作る');
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'みどり家' })).toBeVisible();

  await tab(page, '期限').click();
  const vaults = filter(page, '保管庫');
  await expect(vaults.getByRole('button')).toHaveText(['すべて', '自分だけ', '共有の保管庫']);
  const shared = '共有の保管庫';
  await register(page, '家', { 名前: 'みんなの給湯器', 次の点検の日: near }, shared);
  await register(page, '家', { 名前: 'みんなの家' }, shared);
  await page.goto('/');
  // 最後に登録した保管庫を、開き直しても選んでおく
  await startNew(page);
  await expect(page.getByRole('radio', { name: shared })).toBeChecked();
  await tab(page, '期限')
    .or(page.getByRole('button', { name: '戻る' }))
    .first()
    .click();

  await page.goto('/');
  await expect(band(page)).toContainText(/自分だけ|共有の保管庫/);
  await expect(band(page)).toContainText('ほかに 1 件あります');
  await look(page, '09-vaults');
  await expect(vaults.getByRole('button')).toHaveText(['すべて', '共有の保管庫', '自分だけ']);
  await vaults.getByRole('button', { name: shared }).click();
  await expect(band(page)).toContainText('みんなの給湯器');
  await expect(page.getByText('自分の車')).toHaveCount(0);
  // 一覧でも、開き直しても、同じ保管庫に絞ったまま
  await tab(page, '一覧').click();
  await expect(names(page)).toHaveText(['みんなの給湯器', 'みんなの家']);
  await look(page, '10-list-of-vault');
  await page.reload();
  await expect(vaults.getByRole('button', { name: shared })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(names(page)).toHaveCount(2);
  // 探すときは、絞っていても全部から
  await page.getByRole('searchbox').fill('自分の車');
  await expect(row(page, '自分の車')).toContainText('車・自分だけ');
  await page.getByRole('searchbox').fill('');
  // 絞って見えない保管庫に登録したら、絞るのをやめる
  await register(page, '家', { 名前: '自分の給湯器' }, '自分だけ');
  await tab(page, '一覧').click();
  await expect(vaults.getByRole('button', { name: 'すべて' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(row(page, '自分の給湯器')).toBeVisible();
  expect(errors).toEqual([]);

  // 自分だけの保管庫を開けず、入れる所が決まっていなければ、選ぶ所へ戻す
  await page.addInitScript(() => {
    const { subtle } = crypto;
    const derive = subtle.deriveKey.bind(subtle);
    let first: CryptoKey | undefined;
    subtle.deriveKey = (...[algorithm, key, ...rest]: Parameters<typeof derive>) => {
      first ??= key;
      return key === first ? Promise.reject(new Error('broken')) : derive(algorithm, key, ...rest);
    };
  });
  await page.goto('/');
  await startNew(page);
  await fill(page, { 製品の名前: '架空の炊飯器' });
  await pressReady(page, '保存する');
  await expect(page.getByText('入れる保管庫を選んでください。')).toBeVisible();
  await expect(page.getByRole('radio', { name: shared })).toBeFocused();
  await expect(page.getByRole('radio', { name: shared })).not.toBeChecked();
});
