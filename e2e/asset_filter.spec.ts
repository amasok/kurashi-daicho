// 「お金」の資産を、条件とキーワードでしぼる (docs/assets.md の「しぼり込みとキーワード」)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { button, fill, heldOnDevice, pressReady, tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

/** 空白のない長い口座の名前 */
const LONG = `ながい${'W'.repeat(40)}証券`;

type HeldPart = readonly [holder: string, account: string, wrapper: string, quantity: number];
const held = (
  name: string,
  asset: NonNullable<Product['asset']>,
  parts: readonly HeldPart[],
  more: Partial<Product> = {},
): Product => ({
  ...{ format: 1, kind: 'asset', name, warranties: [], documents: [], editedAt: 1 },
  asset,
  lots: parts.map(([holder, account, wrapper, quantity], index) => ({
    ...{ id: String(index + 1).padStart(12, '0'), holder, account, wrapper, quantity, cost: 800 },
  })),
  quotes: [{ on: '2026-12-25' as never, price: 1000, checkedAt: Date.now() }],
  ...more,
});
const HOLDINGS: readonly Product[] = [
  held(
    'ほしぞら自動車',
    { type: 'stock-jp', region: '日本', sector: '輸送用機器', highDividend: true },
    [
      ['みお', 'みなみ証券', 'nisa-growth', 300],
      ['はると', 'きた証券', 'specific', 100],
    ],
    { dividends: [{ id: 'aaaaaaaaaaaa', month: 6, amount: 30, checkedAt: 1 }] },
  ),
  held('あおば電機', { type: 'stock-jp', region: '日本', sector: '電気機器' }, [
    ['はると', LONG, 'specific', 50],
  ]),
  held(
    '世界の株式',
    { type: 'etf', region: '全世界' },
    [['みお', 'みなみ証券', 'nisa-tsumitate', 20]],
    // 確かめてから長くたっている
    { quotes: [{ on: '2026-12-25' as never, price: 1000, checkedAt: 1 }] },
  ),
];

/** どの幅でもはみ出さないことを確かめ、ASSET_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string, widths = [320, 1200, 390]): Promise<void> {
  const directory = process.env.ASSET_SHOTS;
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    const cut = () =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            '.list-pane, .detail-pane, .sheet, .asset-find, .filter-panel, .active-conditions, .active-conditions button, .chips, .chips label, .totals, .totals dt, .items a',
          ),
        )
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .map(({ className }) => className),
      );
    await expect.poll(cut, `${name} ${String(width)}`).toEqual([]);
    if (directory) await page.screenshot({ path: `${directory}/${name}-${String(width)}.png` });
  }
}

test('条件とキーワードでしぼる。配当の画面にも効き、端末には平文で残らない', async ({ page }) => {
  const sent: string[] = [];
  page.on('request', (request) => {
    sent.push(`${request.url()} ${request.postData() ?? ''}`);
  });
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  const { recoveryKey } = await signUp(page, 'e2e-470@example.com');
  await putProducts(page, recoveryKey, HOLDINGS);
  await page.reload();
  await tab(page, 'お金').click();
  const band = page.locator('.totals');
  const items = page
    .getByRole('region', { name: '持っているもの', exact: true })
    .getByRole('listitem');
  const search = page.getByRole('searchbox', { name: '資産を探す' });
  const active = page.getByRole('group', { name: 'いまの条件' });
  const opener = page.getByRole('button', { name: /^しぼる/ });
  await expect(band).toContainText('みんなの評価額');
  await expect(band).toContainText('470,000円');

  // 条件はシートで選び、その場で効く。閉じると、開いたボタンへ戻る
  await opener.click();
  const sheet = page.getByRole('dialog', { name: 'しぼる条件' });
  const pick = (name: string) => sheet.getByRole('checkbox', { name, exact: true });
  // 1 つにしか分かれない欄は出さない
  await expect(sheet.getByRole('group', { name: '通貨' })).toHaveCount(0);
  await pick('NISA 全部').focus();
  await page.keyboard.press('Space');
  await expect(sheet.getByText('いまの条件に当てはまるのは 2 銘柄です。')).toBeVisible();
  await look(page, '01-sheet', [320, 390]);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(opener).toBeFocused();

  // 同じ銘柄でも、NISA の分だけになる
  await expect(band).toContainText('NISA の評価額');
  await expect(band).toContainText('320,000円');
  await expect(items).toHaveCount(2);
  await expect(active).toContainText('2 銘柄にしぼっています。');
  await look(page, '02-nisa');

  await page.getByRole('link', { name: '配当の予定', exact: true }).click();
  await expect(title(page, '配当の予定')).toBeVisible();
  await expect(active).toContainText('しぼった分だけで計算しています。');
  await expect(band).toContainText('9,000円');
  await look(page, '03-dividends');
  await active.getByRole('button', { name: /^NISA/ }).click();
  await expect(band).toContainText('12,000円');
  await expect(active).toBeFocused();
  await button(page, '戻る').click();
  await expect(band).toContainText('470,000円');

  // 長い口座の名前でも、はみ出さない
  await opener.click();
  await pick(LONG).check();
  await look(page, '04-long', [320, 390]);
  await button(page, '閉じる').click();
  await expect(band).toContainText('しぼった 1 銘柄の評価額');
  await look(page, '05-long');

  // 端末にも通信にも、平文では出ない。読み直しても残る
  await expect.poll(async () => (await heldOnDevice(page)).text).toContain('"assetFilter":{');
  await search.fill('あおば');
  await expect(active).toContainText('「あおば」');
  const text = (await heldOnDevice(page)).text;
  const stored = await page.evaluate(() =>
    JSON.stringify([
      Object.entries(localStorage),
      Object.entries(sessionStorage),
      history.state,
      location.href,
    ]),
  );
  for (const word of [LONG, 'あおば']) {
    for (const place of [text, stored, sent.join('\n')]) {
      expect(place).not.toContain(word);
      expect(place).not.toContain(encodeURIComponent(word));
    }
  }
  await page.reload();
  await expect(band).toContainText('しぼった 1 銘柄の評価額');
  await expect(search).toHaveValue('');
  await expect(items).toHaveCount(1);

  // 1 つも当てはまらなければ、そう伝えて、外せる
  await search.fill('ほしぞら');
  await expect(items).toHaveCount(0);
  // 更新が要るものは、しぼっても減らない
  await expect(page.getByRole('link', { name: /値段の更新が要るもの 1 件/ })).toBeVisible();
  await expect(
    page.getByText('しぼった条件に当てはまる資産は、ここにはありません。'),
  ).toBeVisible();
  await look(page, '06-none');
  await button(page, '条件を外す').click();
  await expect(search).toHaveValue('');
  await expect(items).toHaveCount(3);

  // 持ち主の言葉は、持ち分の単位で見る。金額を隠しても、しぼれる
  await search.fill('ホシゾラ　みお');
  await expect(band).toContainText('300,000円');
  await look(page, '07-word');
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, 'お金').click();
  await search.fill('みなみ');
  await expect(items).toHaveCount(2);
  await expect(page.locator('.heat, .share')).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText(/\d円/);

  // 登録したものが見えなくなる言葉は外す
  await pressReady(page, '資産を足す');
  await fill(page, { 名前: 'なぎさ海運' });
  await pressReady(page, '保存する');
  await expect(title(page, 'なぎさ海運')).toBeVisible();
  await button(page, '戻る').click();
  await expect(search).toHaveValue('');
  await expect(items).toHaveCount(4);
  expect(errors).toEqual([]);
});

test('広い画面では、すぐ下に条件が開く', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 844 });
  const { recoveryKey } = await signUp(page, 'e2e-471@example.com');
  await putProducts(page, recoveryKey, HOLDINGS);
  await page.reload();
  await tab(page, 'お金').click();
  const opener = page.getByRole('button', { name: /^しぼる/ });
  await opener.click();
  await expect(opener).toHaveAttribute('aria-expanded', 'true');
  const panel = page.getByRole('group', { name: 'しぼる条件' });
  await panel.getByRole('checkbox', { name: '日本株', exact: true }).check();
  await expect(page.locator('.totals')).toContainText('日本株の評価額');
  await look(page, '08-panel', [1200]);
  await opener.click();
  await expect(panel).toHaveCount(0);
});
