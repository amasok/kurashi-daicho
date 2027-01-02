// テストだけが使う道具。製品は架空のもの
import { type CalendarDate, parseCalendarDate } from './calendar-date.ts';
import type { Product, ProductDocument, ProductFile, Warranty } from './product.ts';

export function id(number: number): string {
  return `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
}

/** メンテの短い ID */
export const careIdOf = (number: number): string => String(number).padStart(12, '0');

export function date(text: string): CalendarDate {
  const parsed = parseCalendarDate(text);
  if (!parsed) throw new Error(`暦にない日: ${text}`);
  return parsed;
}

/** 項目を除いた写し */
export function without<T extends object, Name extends keyof T>(
  value: T,
  ...names: Name[]
): Omit<T, Name> {
  return Object.fromEntries(
    Object.entries(value).filter(([name]) => !names.includes(name as Name)),
  ) as Omit<T, Name>;
}

export const file: ProductFile = {
  id: id(31),
  key: 'A'.repeat(43),
  type: 'pdf',
  size: 1000,
  pages: 12,
};

export const document: ProductDocument = {
  id: id(21),
  type: 'manual',
  name: '取扱説明書',
  files: [file],
};

export const warranty = { id: id(11), type: 'maker', months: 12 } as const satisfies Warranty;

export const product: Product = {
  format: 1,
  name: 'ほしぞら炊飯器',
  maker: 'ほしぞら電機',
  model: 'HZ-100',
  purchasedOn: date('2026-03-14'),
  warranties: [warranty],
  documents: [document],
  editedAt: 1000,
};

/** 段 6-1・消耗品・定期メンテと車両情報・給油で足した項目が、すべて入った記録。種類に合わない項目も、消さずに残す */
export const everything: Product = {
  ...product,
  kind: 'car',
  warranties: [{ ...warranty, notice: [30, 7] }],
  deadlines: [
    { id: id(41), name: '車検', action: 'renew', dueOn: date('2027-01-31'), months: 24 },
    {
      id: id(42),
      name: '任意保険',
      action: 'auto',
      dueOn: date('2026-05-01'),
      months: 12,
      notice: [],
    },
  ],
  payments: [
    { id: id(51), name: '任意保険', deadlineId: id(42) },
    { id: id(52), name: '駐車場', stoppedOn: date('2026-09-30') },
  ],
  history: [
    { id: id(61), on: date('2026-05-01'), paymentId: id(51), amount: 48_000, every: 12 },
    {
      id: id(62),
      on: date('2025-01-20'),
      deadlineId: id(41),
      previousDueOn: date('2025-01-31'),
      note: '架空の工場',
    },
  ],
  standard: { quantity: 1.5, unit: 'kg' },
  purchases: [
    { id: id(71), on: date('2026-10-01'), price: 1200, quantity: 1.5, unit: 'kg' },
    { id: id(72), on: date('2026-10-31'), price: 1280, shop: 'ほしぞら商店', note: '詰め替え' },
  ],
  stocks: [
    { id: careIdOf(21), on: date('2026-10-01'), quantity: 2, unit: 'kg' },
    { id: careIdOf(22), on: date('2026-11-15'), quantity: 0.5, unit: 'kg', extra: 0.5 },
  ],
  care: [
    { id: careIdOf(1), name: 'オイル交換', every: 6, unit: 'month', distance: 5000, notice: [7] },
    { id: careIdOf(2), name: '洗車', every: 2, unit: 'week' },
  ],
  careLog: [
    {
      ...{ id: careIdOf(11), taskId: careIdOf(1), on: date('2026-10-01'), price: 5500 },
      ...{ shop: 'ほしぞら商店', odometer: 12_000, note: 'フィルターも' },
    },
    { id: careIdOf(12), taskId: careIdOf(2), on: date('2026-11-01') },
  ],
  vehicle: { firstRegistered: '2026-03', color: '白', odometer: 10, fuel: 'regular', tank: 42 },
  vehicleNumbers: { plate: '架空 300 あ 00-00', chassis: 'ABC00-0000000' },
  fuel: [
    {
      ...{ id: careIdOf(21), on: date('2026-10-10'), price: 6500, quantity: 38.52 },
      ...{ odometer: 12_300, shop: 'ほしぞら商店', note: '洗車も', edited: true },
    },
    { id: careIdOf(22), on: date('2026-11-10'), quantity: 20, partial: true },
  ],
  fuelYears: [{ year: 2026, count: 2, price: 12_000, quantity: 70.5, from: 100, to: 900 }],
  fuelFolded: [{ id: careIdOf(23) }, { id: careIdOf(24), year: 2026, price: 6000, quantity: 35.5 }],
  asset: {
    ...{ type: 'gold', purity: '99.99%', highDividend: true, payoutRatio: 35.5 },
    profile: { text: 'メモ', on: date('2026-12-01') },
    settlesNextDay: true,
    distribution: { day: 15, months: [3, 9] },
  },
  lots: [
    { id: careIdOf(41), holder: 'はると', account: '貸金庫', quantity: 2, weight: 1000 },
    {
      ...{ id: careIdOf(43), quantity: 3, weight: 500 },
      plans: [
        { amount: 10_000, day: 10, from: '2026-01', until: '2026-05' },
        { amount: 20_000, day: 25, from: '2026-06' },
      ],
      reinvests: [{ from: '2026-03' }],
    },
    {
      ...{
        id: careIdOf(42),
        quantity: 10,
        weight: 100,
        cost: 4300.5,
        boughtOn: date('2012-05-18'),
      },
      split: { on: date('2024-09-03'), fee: 165_000, weight: 1000, quantity: 1, into: 10 },
    },
  ],
  quotes: [{ on: date('2026-12-01'), price: 20_000.5, checkedAt: 1 }],
  dividends: [
    { id: careIdOf(51), amount: 45, month: 6, holdUntil: '03-29', notice: [7], checkedAt: 1 },
    { id: careIdOf(52), amount: 45.5, month: 12, checkedAt: 1 },
  ],
  dividendLog: [
    { id: careIdOf(53), on: date('2026-06-10'), amount: 42 },
    { id: careIdOf(54), on: date('2026-12-04'), amount: 42.5, received: 58_733 },
  ],
  benefits: [
    {
      ...{ id: careIdOf(55), name: '買い物券', kind: 'amount', months: [3, 9], note: '店で使う' },
      steps: [{ quantity: 100, value: 1000 }, { quantity: 500 }],
    },
    {
      ...{ id: careIdOf(56), name: '割引券', kind: 'percent', months: [3], unused: true },
      ...{ steps: [{ quantity: 100, value: 10 }], spend: 50_000, cap: 4000 },
    },
  ],
  trades: [
    {
      ...{ id: careIdOf(61), lotId: careIdOf(41), on: date('2026-02-01'), kind: 'buy' },
      ...{ quantity: 1, price: 19_000.5, weight: 1000 },
    },
    {
      ...{ id: careIdOf(62), lotId: careIdOf(41), on: date('2026-03-01'), kind: 'adjust' },
      ...{ quantity: 4, cost: 15_000, weight: 1000 },
    },
  ],
  tradeSums: [
    {
      ...{ id: careIdOf(63), lotId: careIdOf(41), kind: 'buy', from: date('2025-01-01') },
      ...{ to: date('2025-02-01'), count: 2, quantity: '20000', amount: '360000000000' },
      ...{ unpriced: 1, weight: 1000 },
    },
  ],
  tradeFolded: [
    { id: careIdOf(63), sum: careIdOf(63), quantity: 1, price: 18_000 },
    { id: careIdOf(64), sum: careIdOf(63), quantity: 1 },
  ],
  tradeFoldedIds: [careIdOf(65)],
  stockSplits: [{ id: careIdOf(66), on: date('2030-04-01'), from: 1, to: 5, keepsDividends: true }],
  rounds: [
    {
      id: careIdOf(43),
      plan: {
        ...{ until: '2026-03', done: ['2026-05'] },
        moved: [{ month: '2026-04', on: date('2026-04-13'), tries: 1 }],
      },
      reinvest: { until: '2026-03' },
    },
  ],
  targets: [{ id: id(81) }, { id: id(82), kind: 'person' }],
  shop: 'ほしぞら電器',
  orderNumber: 'AB-7',
  cancellation: { web: true, url: 'https://example.com/leave', phone: '000-0000', fee: 'なし' },
  disposedOn: date('2026-12-01'),
  disposal: { how: 'sold', amount: 300_000, to: 'ほしぞら商店' },
};

/** 30 日おきに 2 回買った消耗品 */
export const supply: Product = {
  format: 1,
  kind: 'supply',
  name: 'ほしぞら洗剤',
  standard: { quantity: 1.5, unit: 'kg' },
  purchases: [
    { id: id(81), on: date('2026-10-01'), price: 1200, quantity: 1.5, unit: 'kg' },
    {
      ...{ id: id(82), on: date('2026-10-31'), price: 1280, quantity: 1.5, unit: 'kg' },
      ...{ shop: 'ほしぞら商店', note: '詰め替え' },
    },
  ],
  warranties: [],
  documents: [],
  editedAt: 1000,
};

/** 2 人で持っている株 */
export const stock: Product = {
  format: 1,
  kind: 'asset',
  name: 'ほしぞら自動車',
  asset: {
    ...{ type: 'stock-jp', code: '0000', sector: '輸送用機器', region: '日本' },
    profile: { text: '架空の自動車会社', on: date('2026-12-01') },
  },
  lots: [
    {
      ...{ id: careIdOf(1), holder: 'はると', account: 'ひかり証券', wrapper: 'nisa-growth' },
      ...{ quantity: 1000, cost: 2000, boughtOn: date('2024-02-13') },
    },
    {
      ...{ id: careIdOf(2), holder: 'みお', account: 'みなみ証券', wrapper: 'specific' },
      ...{ quantity: 500, cost: 2400 },
    },
  ],
  quotes: [
    { on: date('2026-11-28'), price: 2500, checkedAt: 1 },
    { on: date('2026-12-28'), price: 2650, checkedAt: 2 },
  ],
  warranties: [],
  documents: [],
  editedAt: 1000,
};

/** ドル建ての海外株。1 つ目は買った日のレートが分かり、2 つ目は分からない */
export const dollar: Product = {
  ...{ format: 2, kind: 'asset', name: 'ほしぞらロケット' },
  asset: { type: 'stock-foreign', typeChosen: true, currency: 'usd', code: 'ZZZZ', region: '米国' },
  lots: [
    {
      ...{ id: careIdOf(1), holder: 'はると', account: 'ひかり証券', wrapper: 'nisa-growth' },
      ...{ quantity: 10, cost: 100.5, usdSen: 15_000, boughtOn: date('2025-02-13') },
    },
    { id: careIdOf(2), holder: 'みお', quantity: 4, cost: 120 },
  ],
  quotes: [{ on: date('2026-12-28'), price: 150.25, checkedAt: 2 }],
  ...{ warranties: [], documents: [], editedAt: 1000 },
};

/** 0 円の日もある口座 */
export const cash: Product = {
  ...{ format: 5, kind: 'asset', name: '生活費' },
  asset: { type: 'cash', holder: 'はると' },
  balances: [
    { on: date('2026-12-14'), amount: 0, checkedAt: 1 },
    { on: date('2026-12-28'), amount: 235_000, checkedAt: 2 },
  ],
  ...{ warranties: [], documents: [], editedAt: 1000 },
};

/** 利回りと、円で払った額と、分配金の記録があるドルの MMF */
export const mmf: Product = {
  ...{ format: 6, kind: 'asset', name: 'ひかりドルMMF' },
  asset: {
    ...{ type: 'mmf', holder: 'はると', currency: 'usd', yieldRate: 4200 },
    paid: { yen: 1_500_000, on: date('2026-11-01'), balance: 10_000 },
  },
  balances: [
    { on: date('2026-11-01'), amount: 10_000, checkedAt: 1 },
    { on: date('2026-12-28'), amount: 10_028, checkedAt: 2 },
  ],
  dividendLog: [{ id: careIdOf(1), on: date('2026-11-30'), amount: 35.14, received: 28 }],
  ...{ warranties: [], documents: [], editedAt: 1000 },
};

/** 2 人で持っている、個人向け国債の変動 10 年 */
export const bond: Product = {
  format: 1,
  kind: 'asset',
  name: '個人向け国債 変動10年 第 0 回',
  asset: {
    ...{ type: 'bond', per: 100 },
    bond: {
      ...{ rate: 1250, months: [6, 12], maturesOn: date('2036-12-15') },
      ...{ retail: true, floating: true },
    },
  },
  lots: [
    {
      ...{ id: careIdOf(1), holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
      quantity: 1_000_000,
    },
    { id: careIdOf(2), holder: 'みお', quantity: 500_000 },
  ],
  warranties: [],
  documents: [],
  editedAt: 1000,
};

/** 1 kg のバー 3 本 */
export const gold: Product = {
  format: 1,
  kind: 'asset',
  name: '金地金',
  asset: { type: 'gold', purity: '99.99%' },
  lots: [
    {
      ...{ id: careIdOf(1), holder: 'はると', account: '貸金庫', quantity: 3, weight: 1000 },
      ...{ cost: 4300.5, boughtOn: date('2012-05-18'), shop: 'かがやき貴金属' },
    },
  ],
  quotes: [{ on: date('2026-12-27'), price: 20_000, checkedAt: 1 }],
  warranties: [],
  documents: [],
  editedAt: 1000,
};

/** 2 人が、同じ日に積み立てている投資信託。2 人目は、分配金も再投資する */
export const fund: Product = {
  format: 1,
  kind: 'asset',
  name: 'ほしぞら全世界株式',
  asset: {
    ...{ type: 'fund', per: 10_000, region: '世界' },
    distribution: { day: 20, months: [6, 12] },
  },
  lots: [
    {
      ...{ id: careIdOf(1), holder: 'はると', wrapper: 'nisa-tsumitate' },
      ...{ quantity: 100_000, cost: 20_000 },
      plans: [{ amount: 50_000, day: 10, from: '2026-10' }],
    },
    {
      ...{ id: careIdOf(2), holder: 'みお', wrapper: 'specific' },
      ...{ quantity: 200_000, cost: 20_000 },
      plans: [{ amount: 30_000, day: 10, from: '2026-10' }],
      reinvests: [{ from: '2026-12' }],
    },
  ],
  quotes: [{ on: date('2026-12-28'), price: 25_000, checkedAt: 1 }],
  warranties: [],
  documents: [],
  editedAt: 1000,
};
