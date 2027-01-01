// 紹介のページ (apps/web/about/) の写真を撮り直す。使い方: npm run shots:about
// 中身はすべて架空のもの。実在のメーカー・製品・銘柄・店・人の名前を入れない
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { type Browser, expect, type Locator, type Page, test } from '@playwright/test';
import {
  addedByAgent,
  type CalendarDate,
  type Product,
} from '../../packages/domain/src/library/index.ts';
import { pages } from '../room/support/pdfs.ts';
import { admit, finish, found, openVault, person } from '../support/household.ts';
import { row, sent, startNew, tab, title } from '../support/library.ts';
import { addPdf } from '../support/manuals.ts';
import { putProducts } from '../support/put-products.ts';

const directory =
  process.env.ABOUT_SHOTS ?? new URL('../../apps/web/about/shots/', import.meta.url);

/** 今日から count 日後 */
const day = (count: number) =>
  new Date(Date.now() + count * 864e5).toLocaleDateString('sv-SE') as CalendarDate;
const every = (count: number, step: number) =>
  Array.from({ length: count }, (_, index) => day((index + 1 - count) * step));
const id = () => crypto.randomUUID();
const base = { format: 1, warranties: [], documents: [], editedAt: Date.now() } as const;

const product: Product = {
  ...base,
  name: 'つきのわ 炊飯器',
  maker: 'くものうえ電機',
  model: 'KU-0123',
  place: 'キッチン',
  purchasedOn: day(-170),
  price: 24800,
  warranties: [
    { id: id(), type: 'maker', months: 12, name: '本体' },
    { id: id(), type: 'extended', months: 60, name: '内釜' },
  ],
};
const washer: Product = {
  ...base,
  name: 'しずかな洗濯機',
  maker: 'くものうえ電機',
  model: 'SW-0456',
  place: '洗面所',
  purchasedOn: day(-300),
  warranties: [{ id: id(), type: 'maker', months: 12 }],
};

const [inspection, insurance, fee] = [id(), id(), id()];
const oil = id();
const wash = id();
const car: Product = {
  ...base,
  kind: 'car',
  name: 'あおぞら号',
  deadlines: [
    { id: inspection, name: '車検', action: 'renew', dueOn: day(23), months: 24 },
    { id: insurance, name: '任意保険', action: 'renew', dueOn: day(118), months: 12 },
  ],
  payments: [{ id: fee, name: '任意保険', deadlineId: insurance }],
  history: [{ id: id(), on: day(-247), paymentId: fee, amount: 48000, every: 12 }],
  care: [
    { id: oil, name: 'オイル交換', every: 6, unit: 'month', distance: 5000 },
    { id: wash, name: '洗車', every: 4, unit: 'week' },
  ],
  careLog: [
    { id: id(), taskId: oil, on: day(-100), price: 5500, odometer: 41800 },
    { id: id(), taskId: wash, on: day(-9) },
  ],
  fuel: every(5, 21).map((on, index) => ({
    ...{ id: id(), on, quantity: 30, odometer: 41600 + index * 470 },
    price: [5100, 5130, 5070, 5160, 5190][index] ?? 5100,
  })),
};

const contract = (
  name: string,
  every: number,
  amounts: readonly (readonly [on: CalendarDate, amount: number])[],
  more: Partial<Product> = {},
): Product => {
  const paymentId = crypto.randomUUID();
  return {
    ...{ ...base, kind: 'contract', name },
    payments: [{ id: paymentId, name: every === 1 ? '月額' : '年額' }],
    history: amounts.map(([on, amount]) => ({ id: id(), on, paymentId, amount, every })),
    ...more,
  };
};
const music = contract(
  'うたたね音楽',
  1,
  [
    [day(-700), 980],
    [day(-330), 1080],
    [day(-115), 1280],
  ],
  {
    deadlines: [{ id: id(), name: '更新', action: 'auto', dueOn: day(12), months: 1 }],
    cancellation: { web: true, fee: 'なし' },
  },
);

const detergent: Product = {
  ...{ ...base, kind: 'supply', name: 'あわゆき洗剤' },
  standard: { quantity: 1.5, unit: 'kg' },
  purchases: [0, 1, 2, 3, 4].map((index) => ({
    ...{ id: id(), on: day(-26 - (4 - index) * 38), quantity: 1.5, unit: 'kg' },
    ...{ price: [1180, 1180, 1220, 1220, 1280][index] ?? 1180, shop: 'こもれび商店' },
  })),
};

const quote = (price: number) => [{ on: day(0), price, checkedAt: Date.now() }];
const dividend = (month: number, amount: number, holdUntil: string) => ({
  ...{ id: id(), month, amount, holdUntil, checkedAt: Date.now() },
});
const assets: readonly Product[] = [
  {
    ...{ ...base, kind: 'asset', name: 'そらまめ運輸' },
    asset: { type: 'stock-jp', sector: '運輸', region: '日本', highDividend: true },
    lots: [
      {
        id: id(),
        holder: 'あおい',
        account: 'かくう証券',
        wrapper: 'nisa-growth',
        quantity: 300,
        cost: 1820,
      },
      {
        id: id(),
        holder: 'みお',
        account: 'かくう証券',
        wrapper: 'specific',
        quantity: 100,
        cost: 1950,
      },
    ],
    quotes: quote(2140),
    dividends: [dividend(6, 42, '03-29'), dividend(11, 42, '08-29')],
  },
  {
    ...{ ...base, kind: 'asset', name: 'ゆめみる世界株式' },
    asset: { type: 'fund', region: '世界', per: 10_000 },
    lots: [
      {
        id: id(),
        holder: 'あおい',
        account: 'かくう証券',
        wrapper: 'nisa-tsumitate',
        quantity: 412_000,
        cost: 17_400,
      },
    ],
    quotes: quote(21_350),
  },
  {
    ...{ ...base, kind: 'asset', name: '金の延べ板' },
    asset: { type: 'gold', region: '世界', purity: '999.9' },
    lots: [
      {
        id: id(),
        holder: 'みお',
        account: '家の金庫',
        quantity: 2,
        weight: 10,
        cost: 9800,
        boughtOn: day(-1500),
      },
    ],
    quotes: quote(15_200),
  },
  {
    ...{ ...base, kind: 'asset', name: 'かくう個人国債' },
    asset: {
      type: 'bond',
      region: '日本',
      per: 100,
      bond: { rate: 850, months: [4, 10], maturesOn: day(1200), retail: true },
    },
    lots: [
      {
        id: id(),
        holder: 'あおい',
        account: 'かくう銀行',
        wrapper: 'specific',
        quantity: 300_000,
        cost: 100,
      },
    ],
  },
];

const people: readonly Product[] = [
  ['あおい', '運転免許', 64, 60],
  ['みお', 'パスポート', 290, 120],
].map(([name, deadline, due, months]) => ({
  ...{ ...base, kind: 'person', name: String(name) },
  deadlines: [
    {
      id: id(),
      name: String(deadline),
      action: 'renew',
      dueOn: day(Number(due)),
      months: Number(months),
    },
  ],
}));

const products: readonly Product[] = [
  product,
  washer,
  car,
  music,
  detergent,
  ...assets,
  ...people,
  addedByAgent(
    {
      ...base,
      name: 'ほんわか加湿器',
      maker: 'くものうえ電機',
      model: 'HM-0789',
      purchasedOn: day(0),
      price: 9800,
    },
    'AI のアプリ',
    Date.now(),
  ),
  contract('まちかど回線', 1, [[day(-500), 4950]]),
  contract('よみかけ電子書籍', 12, [[day(-200), 5800]]),
  {
    ...base,
    kind: 'home',
    name: 'こもれびの家',
    deadlines: [{ id: id(), name: '火災保険', action: 'renew', dueOn: day(150), months: 60 }],
  },
];

/** 撮ったものを webp にする。Chromium が書き出せるので、道具を足さない */
async function save(browser: Browser, name: string, png: Buffer): Promise<void> {
  const page = await browser.newPage();
  const webp = await page.evaluate(
    async (source) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d')?.drawImage(image, 0, 0);
      return canvas.toDataURL('image/webp', 0.86).replace(/^.*,/, '');
    },
    `data:image/png;base64,${png.toString('base64')}`,
  );
  await page.close();
  const path =
    directory instanceof URL
      ? fileURLToPath(new URL(`${name}.webp`, directory))
      : `${directory}/${name}.webp`;
  await writeFile(path, Buffer.from(webp, 'base64'));
}

/** 下のメニューに隠れないように外す。次に開いたときには戻る */
const withoutMenu = (page: Page) =>
  page.evaluate(() => {
    document.querySelector('nav[aria-label="メイン"]')?.remove();
  });

/** `from` の上の端から `to` の下の端までを、画面の幅のまま撮る */
async function strip(
  page: Page,
  from: Locator,
  to = from,
  above = 16,
  below = 16,
): Promise<Buffer> {
  await withoutMenu(page);
  const [top, bottom] = await Promise.all([from.boundingBox(), to.boundingBox()]);
  if (!top || !bottom) throw new Error('撮る所がない');
  const scrolled = await page.evaluate(() => window.scrollY);
  const y = Math.max(0, top.y + scrolled - above);
  const height = bottom.y + scrolled + bottom.height + below - y;
  return page.screenshot({ fullPage: true, clip: { x: 0, y, width: 390, height } });
}

test('紹介のページの写真を撮る', async ({ browser }) => {
  test.setTimeout(300_000);
  const owner = await person(browser, 'e2e-1@example.com');
  const { page, recoveryKey } = owner;
  await putProducts(page, recoveryKey, products);
  const shoot = async (name: string, ...place: Parameters<typeof strip>) => {
    await save(browser, name, await strip(...place));
  };
  const section = (name: string) => page.getByRole('region', { name, exact: true });
  const open = async (name: string) => {
    await page.goto('/');
    await tab(page, '一覧').click();
    await row(page, name).first().click();
    await expect(title(page, name)).toBeVisible();
  };

  /** 囲みの 1 つを、余白なしで撮る */
  const card = async (name: string, selector: string) => {
    await withoutMenu(page);
    await save(browser, name, await page.locator(selector).first().screenshot());
  };

  await page.goto('/');
  await expect(row(page, 'あおぞら号').first()).toBeVisible();
  await save(browser, 'deadlines', await page.screenshot());

  await open('つきのわ 炊飯器');
  await addPdf(page, pages(2), { pages: 2 });
  await sent(page);
  await shoot(
    'product',
    page,
    page.locator('.picture').first().locator('..'),
    page.locator('.deadline').first(),
    0,
  );

  await open('あおぞら号');
  await card('car', '.deadline');
  await open('あおぞら号');
  await shoot(
    'fuel',
    page,
    section('給油'),
    section('給油').getByRole('button', { name: '給油した' }),
  );

  await open('うたたね音楽');
  await card('contract', '.payment');
  await open('あわゆき洗剤');
  await shoot(
    'supply',
    page,
    section('次に買う目安'),
    section('買った記録').getByRole('listitem').nth(1),
  );
  await open('こもれびの家');
  await card('home', '.deadline');
  await open('あおい');
  await card('person', '.deadline');

  await open('ほんわか加湿器');
  await card('agent', '.note.stack');

  await page.goto('/');
  await tab(page, 'お金').click();
  await page.getByText('資産', { exact: true }).first().click();
  await expect(page.getByText('みんなの評価額')).toBeVisible();
  await shoot(
    'assets',
    page,
    page.locator('.totals').first(),
    page.getByRole('group', { name: '内訳のヒートマップ' }),
    0,
    4,
  );
  await page.goto('/');
  await tab(page, 'お金').click();
  await page.getByText('資産', { exact: true }).first().click();
  await tab(page, '配当・利子の予定').click();
  await expect(title(page, '配当・利子の予定')).toBeVisible();
  await shoot(
    'dividends',
    page,
    page.locator('.totals').first(),
    page.locator('.month-bars'),
    0,
    4,
  );

  await page.goto('/');
  await startNew(page, 'リマインダー');
  await page.getByLabel('やること', { exact: true }).fill('植木に水をやる');
  await page.getByRole('radio', { name: '毎日' }).check();
  await page.getByLabel('時', { exact: true }).selectOption('08');
  await shoot(
    'todo',
    page,
    page.locator('.back-bar'),
    page.getByRole('group', { name: /知らせ直す/ }),
  );

  await page.goto('/');
  await found(owner);
  const guest = await person(browser, 'e2e-2@example.com');
  await admit(owner, guest, 'みお');
  await openVault(owner);
  await shoot(
    'vault',
    page,
    page.locator('.back-bar'),
    page.getByRole('button', { name: '人を招く' }).or(page.getByRole('link', { name: '人を招く' })),
  );
  await finish([owner, guest]);
});
