// 資産の記録が、数の上限まで埋まっても 31 KiB に収まること (docs/assets.md の「大きさ」)。値は架空のもの
import { expect, it } from 'vitest';
import { addedByAgent, editedByAgent } from './agent-mark.ts';
import { addMonths } from './calendar-date.ts';
import {
  MAX_BENEFIT_STEPS,
  MAX_BENEFITS,
  MAX_DIVIDEND_RECORDS,
  MAX_DIVIDENDS,
  MAX_LIVE_RECORD_BYTES,
  MAX_LOTS,
  MAX_PROFILE_LENGTH,
  MAX_QUOTES,
  parseProduct,
  type Product,
} from './product.ts';
import { fittedRecord, sealedBytes } from './record-input.ts';
import { careIdOf, date, file, id, without } from './test-support.ts';
import { heldLots } from './holding.ts';
import { addTrade } from './trade-record.ts';

const listOf = <T>(length: number, make: (index: number) => T): T[] =>
  Array.from({ length }, (_, index) => make(index));
const on = date('2026-12-28');

const full: Product = {
  ...{ format: 1, kind: 'asset', name: '長'.repeat(20), nickname: '長'.repeat(10) },
  ...{ note: '長'.repeat(300), warranties: [], editedAt: 1_790_000_000_000 },
  picture: { documentId: id(1), thumbnail: 'A'.repeat(5462) },
  documents: listOf(10, (index) => ({
    ...{ id: id(index), type: 'other', name: '長'.repeat(8) },
    files: [{ ...file, id: id(index), size: 1_234_567 }],
  })),
  links: listOf(4, (index) => ({
    ...{ id: id(index), type: 'other', name: '長'.repeat(10) },
    url: `https://example.com/${'a'.repeat(80)}`,
  })),
  asset: {
    ...{ type: 'gold', code: '0000', sector: '長'.repeat(10), region: '長'.repeat(10) },
    ...{ purity: '99.99%', highDividend: true, payoutRatio: 123.4567 },
    ...{ profile: { text: '長'.repeat(MAX_PROFILE_LENGTH), on } },
  },
  lots: listOf(MAX_LOTS, (index) => ({
    ...{ id: careIdOf(index), holder: '長'.repeat(6), account: '長'.repeat(10) },
    ...{ quantity: 1000, weight: 1000, cost: 12_345.6789, boughtOn: on, shop: '長'.repeat(10) },
    split: {
      ...{ on, shop: '長'.repeat(10), fee: 165_000 },
      ...{ weight: 1000, quantity: 1000, into: 1000 },
    },
  })),
  quotes: listOf(MAX_QUOTES, (index) => ({
    ...{ on: addMonths(on, -index), price: 123_456.7891, checkedAt: 1_790_000_000_000 },
  })),
};

/** 毎月の予定と、入った額がいっぱいの分 */
const paid: Partial<Product> = {
  dividends: listOf(MAX_DIVIDENDS, (index) => ({
    ...{ id: careIdOf(index), amount: 12_345.6789, month: 12, holdUntil: '12-29', notice: [] },
    checkedAt: 1_790_000_000_000,
  })),
  dividendLog: listOf(MAX_DIVIDEND_RECORDS, (index) => ({
    ...{ id: careIdOf(100 + index), on: addMonths(on, -index), amount: 12_345.6789 },
    received: 123_456_789,
  })),
};

const benefits: Product['benefits'] = listOf(MAX_BENEFITS, (index) => ({
  ...{ id: careIdOf(200 + index), name: '長'.repeat(12), kind: 'percent', months: [3, 6, 9, 12] },
  steps: listOf(MAX_BENEFIT_STEPS, (step) => ({ quantity: 10_000 * (step + 1), value: 12.5 })),
  ...{ spend: 1_234_567, cap: 123_456, unused: true, note: '長'.repeat(20) },
}));

it('株の持ち分・値段・配当・優待が、どれもいっぱいで、どれも確かめていなくても収まる', () => {
  const lots = listOf(MAX_LOTS, (index) => ({
    ...{ id: careIdOf(index), holder: '長'.repeat(6), account: '長'.repeat(10) },
    ...{ wrapper: 'nisa-tsumitate', quantity: 12_345.6789, cost: 12_345.6789, boughtOn: on },
  }));
  const asset = { ...full.asset, type: 'stock-jp' };
  const marked = addedByAgent(
    { ...full, ...paid, asset, lots, benefits },
    'お手伝い',
    1_790_000_000_000,
  );
  expect(parseProduct(JSON.stringify(marked)).status).toBe('editable');
  expect(sealedBytes(marked)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
});

it('債券の持ち分・値段・入った利子が、どれもいっぱいで、どれも確かめていなくても収まる', () => {
  const lots = listOf(MAX_LOTS, (index) => ({
    ...{ id: careIdOf(index), holder: '長'.repeat(6), account: '長'.repeat(10) },
    ...{ wrapper: 'specific', quantity: 1_234_567_890, cost: 12_345.6789, boughtOn: on },
  }));
  const { code, region, sector, profile } = full.asset ?? {};
  const asset = {
    ...{ type: 'bond', per: 100, code: code ?? '', region: region ?? '', sector: sector ?? '' },
    ...(profile && { profile }),
    bond: {
      ...{ rate: 12_345, months: listOf(12, (month) => month + 1), maturesOn: on },
      ...{ floating: true, notice: [365, 180, 90, 60, 30, 14, 7, 3, 1, 0] },
    },
    rateCheckedAt: 1_790_000_000_000,
  };
  const { dividendLog = [] } = paid;
  const marked = addedByAgent({ ...full, asset, lots, dividendLog }, 'お手伝い', 1_790_000_000_000);
  expect(parseProduct(JSON.stringify(marked)).status).toBe('editable');
  expect(sealedBytes(marked)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
});

it('持ち分がすべて精錬分割したもので、値段がいっぱいで、どれも確かめていなくても収まる', () => {
  const marked = addedByAgent(full, 'お手伝い', 1_790_000_000_000);
  expect(parseProduct(JSON.stringify(marked)).status).toBe('editable');
  expect(sealedBytes(marked)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
});

it('名前・口座・店が、どれも上限の 40 文字でも、写真と書類がなければ収まる', () => {
  const long = '長'.repeat(40);
  const lots = (full.lots ?? []).map((lot) => ({
    ...{ ...lot, holder: long, account: long, shop: long },
    ...(lot.split && { split: { ...lot.split, shop: long } }),
  }));
  const { picture, ...plain } = full;
  expect(picture).toBeDefined();
  const size = sealedBytes({ ...plain, lots, documents: [] });
  expect(size).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
});

it('毎月の積立が 4 つある投資信託は、値段と分配金がいっぱいで、どれも確かめていなくても、20 年分が収まる', () => {
  const lots = listOf(4, (index) => ({
    ...{ id: careIdOf(index), holder: '長'.repeat(6), account: '長'.repeat(10) },
    ...{ wrapper: 'nisa-tsumitate', quantity: 12_345.6789, cost: 12_345.6789 },
    boughtOn: date('2006-01-01'),
    plans: listOf(2, (term) => ({
      ...{ amount: 123_456, day: 10, from: `20${String(26 + term)}-01`, until: '2027-12' },
    })),
    reinvests: [{ from: '2006-01' }],
  }));
  /** 1 年分が途中で抜け、日も替えてある */
  const track = {
    ...{ until: '2025-12', done: listOf(3, (month) => `2027-0${String(month + 1)}`) },
    moved: listOf(3, (month) => ({ month: `2026-0${String(month + 1)}`, on, tries: 10 })),
  };
  const rounds = lots.map((lot) => ({ id: lot.id, plan: track, reinvest: track }));
  let product: Product = addedByAgent(
    {
      ...{ ...full, ...paid, lots, rounds },
      asset: {
        ...{ ...full.asset, type: 'fund', per: 10_000, settlesNextDay: true },
        distribution: { day: 31, months: listOf(12, (month) => month + 1) },
      },
    },
    'お手伝い',
    1_790_000_000_000,
  );
  for (let month = 0; month < 240; month += 1) {
    for (const { id: lotId } of lots) {
      const added = addTrade(
        product,
        {
          ...{ id: careIdOf(1000 + month * 4 + Number(lotId)), lotId, kind: 'buy' },
          ...{ on: addMonths(date('2006-01-10'), month), from: 'plan' },
          ...{ quantity: 12_345.6789, price: 12_345.6789 },
        },
        1_790_000_000_000,
      );
      if (typeof added === 'string') throw new Error(`${String(month)} か月目: ${added}`);
      product = fittedRecord(editedByAgent(product, added, 'お手伝い', 1_790_000_000_000));
      expect(sealedBytes(product)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    }
  }
  expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
  // 積立の設定と進み具合が入った分、残る売買は減る
  expect(product.trades?.length).toBeGreaterThanOrEqual(20);
  expect(product.tradeSums).toHaveLength(4);
  expect(heldLots(product).map(({ quantity }) => quantity)).toEqual(
    lots.map(() => Number((12_345.6789 * 241).toFixed(4))),
  );
});

it('ドル建ての持ち分・値段・配当・優待が、どれもいっぱいで収まる。写真・書類・優待がなければ、20 年買い増しても収まる', () => {
  const lots = listOf(MAX_LOTS, (index) => ({
    ...{ id: careIdOf(index), holder: '長'.repeat(6), account: '長'.repeat(10) },
    ...{ wrapper: 'nisa-tsumitate', quantity: 12_345.6789, cost: 12_345.6789, usdSen: 15_678 },
    boughtOn: date('2006-01-01'),
  }));
  const asset = {
    ...{ ...full.asset, type: 'stock-foreign', typeChosen: true, currency: 'usd' as const },
  };
  let product: Product = addedByAgent(
    { ...full, ...paid, format: 2, asset, lots, benefits },
    'お手伝い',
    1_790_000_000_000,
  );
  expect(sealedBytes(product)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
  product = without(product, 'benefits', 'picture', 'links', 'note');
  product = { ...product, documents: [] };
  for (let index = 0; index < 240; index += 1) {
    const added = addTrade(
      product,
      {
        ...{ id: careIdOf(1000 + index), lotId: careIdOf(index % 4) },
        ...{ on: addMonths(date('2006-01-10'), index), quantity: 1234.5678, price: 12_345.6789 },
        ...{ kind: 'buy', usdSen: 12_345 },
      },
      1_790_000_000_000,
    );
    if (typeof added === 'string') throw new Error(`${String(index)} 回目: ${added}`);
    product = fittedRecord(editedByAgent(product, added, 'お手伝い', 1_790_000_000_000));
    expect(sealedBytes(product)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
  }
  expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
  expect(product.trades?.length).toBeGreaterThanOrEqual(12);
  expect(product.tradeSums?.every(({ yen }) => yen !== undefined)).toBe(true);
  // どの売買にもレートがあるので、まとめても、円の平均の買値が分かる
  expect(heldLots(product).every(({ yenCost }) => yenCost !== undefined)).toBe(true);
});
