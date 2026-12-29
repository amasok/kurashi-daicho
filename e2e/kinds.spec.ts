// 5 種類の登録・詳細・更新と、期限・支払いの直し。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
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

test.beforeEach(() => {
  // 登録と鍵の計算を挟む
  test.setTimeout(90_000);
});

const WIDTHS = [320, 390, 1200];

/** 画面のエラーを集める。ログインする前の 401 は数えないように、ログインの後に呼ぶ */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/** どの幅でもはみ出さないことを確かめ、KIND_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const size = page.viewportSize();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.list-pane, .detail-pane, .field, .field-pair, .chips, .kinds button, .deadline, .payment, .rows li, .button',
        ),
      )
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(({ className }) => className),
    );
    expect(cut, `${name} ${String(width)}`).toEqual([]);
    const directory = process.env.KIND_SHOTS;
    if (directory) {
      await page.screenshot({
        path: `${directory}/${name}-${String(width)}.png`,
        fullPage: true,
      });
    }
  }
  if (size) await page.setViewportSize(size);
}

const card = (page: Page, name: string) =>
  page.locator('.deadline').filter({ has: page.getByRole('heading', { name, exact: true }) });

/** 今日から、何日か後の日付 */
const dayAfter = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() + count * 864e5).toLocaleDateString('sv-SE'), days);
const year = (date: string, years: number) =>
  `${String(Number(date.slice(0, 4)) + years)}${date.slice(4)}`;
const written = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return `${String(y)}年${String(m)}月${String(d)}日`;
};

async function toList(page: Page): Promise<void> {
  await tab(page, '一覧').click();
}

test('5 種類を、名前だけでも、くわしくも登録して直せる', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-112@example.com');
  const errors = watchErrors(page);
  const due = '2096-03-14';

  await pressReady(page, '登録');
  await expect(title(page, '何を登録しますか')).toBeFocused();
  await expect(page.locator('.kinds strong')).toHaveText([
    ...['製品', '車', '家', '契約', '人', '消耗品', '資産', 'リマインダー'],
  ]);
  await look(page, '01-kinds');
  await page.getByRole('button', { name: /^製品/ }).click();
  await expect(page.getByLabel('型番')).toBeHidden();
  await expect(page.getByText('あなただけが見られます')).toBeVisible();
  await look(page, '02-new-product');
  await openDetails(page);
  await fill(page, { 製品の名前: '架空の掃除機', メーカー: 'ミナト電機', 購入日: '2096-01-10' });
  await page.getByLabel('保証の長さ').selectOption('1 年');
  await look(page, '03-new-product-open');
  await pressReady(page, '保存する');
  await expect(title(page, '架空の掃除機')).toBeVisible();
  await expect(card(page, 'メーカー保証')).toContainText('2097年1月9日');
  await look(page, '04-product');

  await toList(page);
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: 'うちの車', 次の車検: due });
  await look(page, '05-new-car');
  await pressReady(page, '保存する');
  await expect(card(page, '車検')).toContainText('2096年3月14日');
  await expect(button(page, 'この記録を消す')).toBeVisible();
  await pressReady(page, '編集');
  await fill(page, { メーカー: '架空自動車', メモ: '鍵は玄関' });
  await pressReady(page, '保存する');
  await expect(page.getByText('鍵は玄関')).toBeVisible();
  // 種類も期限も、直しても残る
  await expect(card(page, '車検')).toBeVisible();
  await look(page, '06-car');

  await toList(page);
  await startNew(page, '家');
  await fill(page, { 名前: '給湯器' });
  await look(page, '07-new-home');
  await pressReady(page, '保存する');
  await expect(title(page, '給湯器')).toBeVisible();
  await expect(page.getByText('期限は、まだありません。')).toBeVisible();
  await look(page, '08-home');

  await toList(page);
  await startNew(page, '契約');
  // 契約だけは、金額と更新日も畳まない
  await fill(page, { 名前: 'そらいろ音楽配信', 金額: '９８０', 次の更新日: due });
  await look(page, '09-new-contract');
  await openDetails(page);
  await page.getByLabel('できる', { exact: true }).check();
  await fill(page, { 解約のページ: 'http://example.com/leave', 違約金: 'なし' });
  await pressReady(page, '保存する');
  await expect(page.getByText('「https://」で始まる URL を貼ってください。')).toBeVisible();
  await expect(page.getByLabel('解約のページ')).toBeFocused();
  await fill(page, { 解約のページ: 'https://example.com/leave' });
  await look(page, '10-new-contract-open');
  await pressReady(page, '保存する');
  await expect(title(page, 'そらいろ音楽配信')).toBeVisible();
  await expect(card(page, '更新日')).toContainText('自動で更新されます');
  await expect(button(page, '更新日を更新した')).toHaveCount(0);
  await expect(page.locator('.payment')).toContainText('毎月 980円');
  await expect(page.getByRole('link', { name: /^example\.com/ })).toBeVisible();
  // 契約は、手放すのではなく、解約する
  await expect(button(page, '手放した')).toHaveCount(0);
  await expect(button(page, '解約した')).toBeVisible();
  await look(page, '11-contract');

  await toList(page);
  await startNew(page, '人');
  await openDetails(page);
  await fill(page, { 名前: '運転免許', 有効期限: due });
  await look(page, '12-new-person');
  await pressReady(page, '保存する');
  await expect(card(page, '有効期限')).toContainText('2096年3月14日');
  await look(page, '13-person');
  await sent(page);

  await page.reload();
  await toList(page);
  for (const name of ['架空の掃除機', 'うちの車', '給湯器', 'そらいろ音楽配信', '運転免許']) {
    await expect(row(page, name)).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('「人」には、メモ・書類・リンク・金額を入れる道がない', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-113@example.com');
  await startNew(page, '人');
  await openDetails(page);
  await expect(page.getByText('番号や書類の画像は入れません。')).toBeVisible();
  await expect(page.getByRole('textbox', { name: /メモ|価格|金額|公式サイト|型番/ })).toHaveCount(
    0,
  );
  await fill(page, { 名前: 'パスポート', 有効期限: await dayAfter(page, 20) });
  await pressReady(page, '保存する');
  await expect(card(page, '有効期限')).toBeVisible();
  await sent(page);
  const product = new URL(page.url()).pathname;
  await expect(page.getByText(/書類|写真|支払い|お金|リンク|手放した/)).toHaveCount(0);
  await pressReady(page, '有効期限を更新した');
  await page.getByText('更新した日を直す').click();
  await expect(page.getByLabel('更新した日', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: /メモ|金額/ })).toHaveCount(0);
  await pressReady(page, '更新する');
  await page.getByRole('link', { name: /有効期限を更新/ }).click();
  await expect(title(page, '更新の記録を直す')).toBeVisible();
  await expect(page.getByRole('textbox', { name: /メモ|金額/ })).toHaveCount(0);

  // 場所を直に開いても入れられない
  for (const path of ['documents/new', 'picture', 'payments/new']) {
    await page.goto(`${product}/${path}`);
    await expect(page.getByRole('heading', { name: /入れられません$/ })).toBeVisible();
    await expect(page.locator('form, input')).toHaveCount(0);
  }
});

test('1 回押すだけで更新でき、記録が残り、後から直せる', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-114@example.com');
  const errors = watchErrors(page);
  await startNew(page, '車');
  await openDetails(page);
  const due = await dayAfter(page, 12);
  await fill(page, { 名前: 'うちの車', 次の車検: due });
  await pressReady(page, '保存する');
  await expect(card(page, '車検')).toContainText('あと 12 日');
  await sent(page);

  await pressReady(page, '車検を更新した');
  await expect(page.getByText(`いまの期限は ${written(due)} です。`)).toBeFocused();
  const next = await page.getByLabel('次の期限').inputValue();
  expect(next.slice(0, 7)).toBe(year(due, 2).slice(0, 7));
  await look(page, '20-renew');
  await page.getByText('かかったお金とメモを残す').click();
  await look(page, '21-renew-open');
  // やめたら、押したボタンに戻る
  await button(page, 'やめる').click();
  await expect(button(page, '車検を更新した')).toBeFocused();
  await pressReady(page, '車検を更新した');
  await pressReady(page, '更新する');
  await expect(page.getByText(`次の車検は ${written(next)} です。`)).toBeFocused();
  await expect(card(page, '車検')).toContainText(written(next));
  await look(page, '22-renewed');

  await page.getByRole('link', { name: /車検を更新/ }).click();
  await fill(page, { 金額: '98,000', メモ: 'ブレーキの部品を交換' });
  await look(page, '23-history');
  await pressReady(page, '保存する');
  await expect(page.getByText('ブレーキの部品を交換')).toBeVisible();
  await expect(page.getByRole('link', { name: /車検を更新/ })).toContainText('98,000円');
  await sent(page);
  await page.reload();
  await expect(page.getByRole('link', { name: /車検を更新/ })).toContainText('98,000円');
  expect(errors).toEqual([]);
});

test('期限と支払いを足し、金額が変わったことを残し、直して消せる', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-115@example.com');
  const errors = watchErrors(page);
  await startNew(page, '家');
  await fill(page, { 名前: 'わが家' });
  await pressReady(page, '保存する');
  await page.getByRole('link', { name: '期限を足す' }).click();
  await pressReady(page, '保存する');
  await expect(page.getByLabel('何の期限')).toBeFocused();
  await fill(page, { 何の期限: '火災保険の満期', 期限: await dayAfter(page, 200) });
  await page.getByLabel('次までの長さ').selectOption('5 年');
  await look(page, '30-deadline');
  await pressReady(page, '保存する');
  await expect(card(page, '火災保険の満期')).toBeVisible();

  await page.getByRole('link', { name: '支払いを足す' }).click();
  await fill(page, {
    何の支払い: '火災保険料',
    金額: '12000',
    いつから: await dayAfter(page, -400),
  });
  await page.getByLabel('払う間隔').selectOption('毎年');
  await page.getByLabel('一緒に払う更新').selectOption('火災保険の満期');
  await look(page, '31-payment');
  await pressReady(page, '保存する');
  const payment = page.locator('.payment');
  await expect(payment).toContainText('毎年 12,000円');
  await pressReady(page, '火災保険料の金額が変わった');
  await expect(page.getByText('新しい金額を入れてください')).toBeFocused();
  await fill(page, { 金額: '15,000' });
  await look(page, '32-price');
  await pressReady(page, '保存する');
  await expect(payment.getByRole('listitem')).toHaveCount(2);
  await expect(payment.locator('.figures')).toContainText('毎年 15,000円');
  await expect(button(page, '火災保険料の金額が変わった')).toBeFocused();

  await pressReady(page, '火災保険の満期のお知らせ');
  await expect(page.getByText('いつ知らせるかを選びます')).toBeFocused();
  await page.getByLabel('1 年前').check();
  await look(page, '33-notice');
  await pressReady(page, '保存する');
  await expect(card(page, '火災保険の満期')).toContainText('1 年前');

  await pressReady(page, '火災保険の満期を更新した');
  await expect(
    page.getByText('火災保険料は、いまの金額（毎年 15,000円）で記録します'),
  ).toBeVisible();
  await pressReady(page, '更新する');
  await expect(page.getByText(/次の火災保険の満期は/)).toBeFocused();
  await look(page, '34-home-full');

  await page.getByRole('link', { name: '火災保険の満期を直す' }).click();
  await pressReady(page, 'この期限を消す');
  await pressReady(page, '消す');
  await expect(page.getByText('期限は、まだありません。')).toBeVisible();
  await expect(page.getByText('消した期限を更新')).toBeVisible();
  await page.getByRole('link', { name: '火災保険料の支払いを直す' }).click();
  await pressReady(page, 'この支払いを消す');
  await pressReady(page, '消す');
  await expect(payment).toHaveCount(0);
  await sent(page);
  expect(errors).toEqual([]);
});

test('オフラインで更新したものが、つながると送られる', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-116@example.com');
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: 'うちの車', 次の車検: await dayAfter(page, 5) });
  await pressReady(page, '保存する');
  await expect(card(page, '車検')).toBeVisible();
  await sent(page);

  await context.setOffline(true);
  await pressReady(page, '車検を更新した');
  const next = await page.getByLabel('次の期限').inputValue();
  await pressReady(page, '更新する');
  await expect(card(page, '車検')).toContainText(written(next));
  await expect(page.locator('.waiting').first()).toBeVisible();

  const put = page.waitForResponse(
    (response) => response.request().method() === 'PUT' && response.ok(),
  );
  await context.setOffline(false);
  await put;
  await sent(page);
  await page.reload();
  await expect(card(page, '車検')).toContainText(written(next));
  await expect(page.getByRole('link', { name: /車検を更新/ })).toHaveCount(1);
});

test('ほかの画面で先に更新されていたら、2 回進めない', async ({ context, page }) => {
  await signUp(page, 'e2e-117@example.com');
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: 'うちの車', 次の車検: await dayAfter(page, 5) });
  await pressReady(page, '保存する');
  await expect(card(page, '車検')).toBeVisible();
  await sent(page);
  const other = await context.newPage();
  await other.goto(new URL(page.url()).pathname);
  await pressReady(other, '車検を更新した');
  const next = await other.getByLabel('次の期限').inputValue();
  await pressReady(page, '車検を更新した');
  await pressReady(page, '更新する');
  await sent(page);
  // 開いたままの画面は、新しい期限から計算し直す
  await expect(other.getByText(`いまの期限は ${written(next)} です。`)).toBeVisible();
  await expect(other.getByLabel('次の期限')).not.toHaveValue(next);
});

test('「更新した」を開いている間に金額が変わったら、新しい金額で記録する', async ({ page }) => {
  await signUp(page, 'e2e-120@example.com');
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: 'うちの車', 次の車検: await dayAfter(page, 5) });
  await pressReady(page, '保存する');
  await page.getByRole('link', { name: '支払いを足す' }).click();
  await fill(page, { 何の支払い: '保険料', 金額: '12000' });
  await page.getByLabel('一緒に払う更新').selectOption('車検');
  await pressReady(page, '保存する');

  await pressReady(page, '車検を更新した');
  await expect(page.getByText('いまの金額（毎月 12,000円）')).toBeVisible();
  await pressReady(page, '保険料の金額が変わった');
  const panel = page.getByRole('form', { name: '保険料の金額が変わった' });
  await panel.getByLabel('金額', { exact: true }).fill('15000');
  await pressReady(page, '保存する');
  await expect(page.getByText('いまの金額（毎月 15,000円）')).toBeVisible();
  await pressReady(page, '更新する');
  await expect(page.getByText(/次の車検は/)).toBeFocused();
  await expect(page.locator('.payment .figures')).toContainText('毎月 15,000円');
});

test('共有の保管庫があれば、入れる所を選べ、次もそこを選んでおく', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { recoveryKey } = await signUp(page, 'e2e-121@example.com');
  await tab(page, '設定').click();
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await fill(page, { 保管庫の名前: 'みどり家', あなたの名前: 'あおい' });
  await button(page, '作る').click();
  await button(page, '復旧キーで開く').click();
  await fill(page, { 復旧キー: recoveryKey });
  await button(page, '開く').click();
  await expect(page.getByText('みどり家').first()).toBeVisible();

  await toList(page);
  await startNew(page, '車');
  await expect(page.getByLabel('自分（あなただけ）')).toBeChecked();
  await fill(page, { 名前: 'うちの車' });
  await page.getByLabel('みどり家（共有）').check();
  await look(page, '40-vaults');
  await pressReady(page, '保存する');
  await expect(title(page, 'うちの車')).toBeVisible();
  await sent(page);
  await toList(page);
  await startNew(page, '家');
  await expect(page.getByLabel('みどり家（共有）')).toBeChecked();
});
