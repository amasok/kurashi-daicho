// 「優待を入れる / 配当だけ」を壊しにいく (docs/assets.md の「株主優待」)。中身は架空のもの
import { type Benefit, type CalendarDate, type Lot, type Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import {
  dividendRows,
  highChoices,
  listYields,
} from '../src/contexts/library/application/dividends.ts';
import type { Holder } from '../src/contexts/library/application/ports.ts';
import type { ProductEntry, VaultChoice } from '../src/contexts/library/index.ts';

const TODAY = '2026-12-30' as CalendarDate;
let count = 0;
const nextId = () => String((count += 1)).padStart(12, '0');
const lot = (holder: string, quantity: number, cost?: number): Lot => ({
  ...{ id: nextId(), quantity, holder },
  ...(cost !== undefined && { cost }),
});
const entry = (name: string, part: Partial<Product>, price?: number): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, asset: { type: 'stock-jp', highDividend: true } },
    ...{ warranties: [], documents: [], editedAt: 1 },
    ...(price !== undefined && {
      quotes: [{ on: '2026-12-28' as CalendarDate, price, checkedAt: 1 }],
    }),
    ...part,
  },
});
const pay = (amount: number) => ({ id: nextId(), amount, month: 6, checkedAt: 1 });
const voucher = (): Benefit => ({
  ...{ id: nextId(), name: '券', kind: 'amount', months: [3] },
  steps: [{ quantity: 100, value: 1000 }],
});

const ENTRIES = [
  entry(
    'A',
    { lots: [lot('あ', 100, 1000), lot('い', 100)], dividends: [pay(30)], benefits: [voucher()] },
    2000,
  ),
  entry('B', { lots: [lot('あ', 100, 500)], benefits: [voucher()] }),
  entry('C', { lots: [lot('い', 50, 800), lot('あ', 100, 800)], dividends: [pay(10)] }, 900),
];
const stripped: ProductEntry[] = ENTRIES.map((each) => ({
  ...each,
  product: Object.fromEntries(
    Object.entries(each.product).filter(([name]) => name !== 'benefits'),
  ) as unknown as Product,
}));
const rowsOf = (entries: ProductEntry[], chosen: readonly Holder[]) =>
  dividendRows(listAssets(entries, chosen, TODAY, false, []));

describe('配当だけは、優待のない記録と同じ数', () => {
  it.each<[string, readonly Holder[]]>([
    ['みんな', []],
    ['あ', ['あ']],
    ['い', ['い']],
  ])('だれの分が %s', (_, chosen) => {
    for (const only of ['all', 'high'] as const) {
      const given = listYields(rowsOf(ENTRIES, chosen), only, false);
      const plain = listYields(rowsOf(stripped, chosen), only, false);
      expect(given.total).toEqual(plain.total);
      expect(given.paid).toBe(plain.paid);
      const shown = ({ rows }: typeof given) =>
        rows.map(({ entry: { id }, shown: total, share }) => [id, total, share]);
      expect(shown(given)).toEqual(shown(plain));
    }
    const vaults = [{ id: 'mine', canChange: true }] as unknown as VaultChoice[];
    const rates = (entries: ProductEntry[]) =>
      highChoices({ entries, vaults, countsBenefits: false }, TODAY, []).map(
        ({ entry: { id }, onCost }) => [id, onCost],
      );
    expect(rates(ENTRIES)).toEqual(rates(stripped));
  });
});

describe('全体は、合計どうしの割り算', () => {
  it('買値か値段のない持ち分は、優待も一緒に外す', () => {
    const { total } = listYields(rowsOf(ENTRIES, []), 'all', true);
    // A: 買値があるのは あ の分 (3,000 + 1,000) ÷ 100,000。B: 1,000 ÷ 50,000。C: 1,500 ÷ 120,000
    expect(total.onCost).toBeCloseTo((4000 + 1000 + 1500) / 270_000, 12);
    // 値段のない B は、優待ごと外す
    expect(total.onValue).toBeCloseTo((8000 + 1500) / (400_000 + 135_000), 12);
  });
});
