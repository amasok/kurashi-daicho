// いま売ったときの税金と、足りないものの並びの境界。中身もレートも架空のもの
import type { CalendarDate, Lot, Product, Trade } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import {
  dividendYear,
  type PaidDividend,
} from '../src/contexts/library/application/dividend-year.ts';
import { gainTaxIn } from '../src/contexts/library/application/gain-tax.ts';
import {
  gapOf,
  missingLots,
  rateGapOf,
  valueGapOf,
} from '../src/contexts/library/application/missing.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const hex = (at: number) => at.toString(16).padStart(12, '0');
const lot = (at: number, part: Partial<Lot> = {}): Lot => ({ id: hex(at), quantity: 1, ...part });
/** 値段は 1,000 円 */
const entry = (name: string, lots: Lot[], part: Partial<Product> = {}): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, asset: { type: 'stock-jp' }, lots },
    ...{ warranties: [], documents: [], editedAt: 1 },
    quotes: [{ on: TODAY, price: 1000, checkedAt: 1 }],
    ...part,
  },
});
const list = (entries: ProductEntry[]) => listAssets(entries, [], TODAY, false, []);

describe('税の境界', () => {
  it('1 円未満は人ごとに切り捨てる。全角の空白と半角カナは、同じ人の書き方とみなす', () => {
    const two = gainTaxIn(
      list([entry('a', [lot(1, { cost: 996, holder: 'はると' }), lot(2, { cost: 996 })])]).rows,
    );
    expect(two?.taxed).toMatchObject({ gain: 8, tax: 0, net: 8 });
    const one = gainTaxIn(
      list([
        entry('a', [
          lot(1, { cost: 996, holder: 'はると' }),
          lot(2, { cost: 999, holder: '　ﾊﾙﾄ　' }),
        ]),
      ]).rows,
    );
    expect(one?.taxed).toMatchObject({ gain: 5, tax: 1, net: 4, isOffset: false });
    expect(one?.taxed?.people).toHaveLength(1);
  });

  it('空白だけの持ち主は、持ち主なしと同じ 1 人', () => {
    const { rows } = list([
      entry('a', [lot(1, { cost: 997, holder: ' ' }), lot(2, { cost: 998 })]),
    ]);
    expect(gainTaxIn(rows)?.taxed?.people).toEqual([{ holder: undefined, gain: 5, tax: 1 }]);
  });

  it('売り切った持ち分は、どの組にも、入れていない数にも入れない', () => {
    const sold: Trade = {
      ...{ id: hex(9), lotId: hex(1), on: day('2026-05-01'), kind: 'sell' },
      ...{ quantity: 1, price: 2000 },
    };
    // 残りの持ち分がある銘柄は、一覧に出たままになる
    const held = lot(2, { cost: 900 });
    const sale = [sold];
    const { rows, total } = list([
      entry('a', [lot(1, { wrapper: 'nisa-growth' }), held], { trades: sale }),
    ]);
    expect(gainTaxIn(rows)).toMatchObject({ nisa: undefined, taxed: { gain: 100 }, excluded: [] });
    expect(missingLots(rows, total).uncosted).toEqual([]);
  });

  it('レートが 1 つもないドル建ては、税に入れず、直す所はないと返す', () => {
    const { rows } = list([
      entry('円の株', [lot(1, { cost: 900 })]),
      entry('ドルの株', [lot(2, { cost: 5 })], {
        asset: { type: 'stock-foreign', typeChosen: true, currency: 'usd' },
      }),
    ]);
    const found = gainTaxIn(rows);
    expect(found?.taxed?.gain).toBe(100);
    const [excluded, ...others] = found?.excluded ?? [];
    expect(others).toEqual([]);
    expect(excluded && gapOf(excluded, TODAY)).toEqual({ lacks: 'rate-now', at: undefined });
    expect(excluded && valueGapOf(excluded, TODAY)).toEqual({ lacks: 'rate-now', at: undefined });
  });

  it('先の日付の値段しかなければ、値段を入れる所を返す', () => {
    const quotes = [{ on: day('2026-12-30'), price: 1000, checkedAt: 1 }];
    const { rows, total } = list([entry('a', [lot(1, { cost: 1 })], { quotes })]);
    const [missing] = missingLots(rows, total).unvalued;
    expect(missing && gapOf(missing, TODAY)).toEqual({ lacks: 'price', at: 'quote' });
  });
});

it('入れていない持ち分は、呼び名の順に並べる', () => {
  const { rows, total } = list([
    // 評価額の順 (あ、う、ん) とは逆になる
    entry('あ', [lot(1, { quantity: 3 })], { nickname: 'ん' }),
    entry('ん', [lot(2)], { nickname: 'あ' }),
    entry('う', [lot(3, { quantity: 2 })]),
  ]);
  const ids = (lots: { entry: ProductEntry }[]) => lots.map((each) => each.entry.id);
  expect(ids([...missingLots(rows, total).uncosted])).toEqual(['ん', 'う', 'あ']);
});

it('その日のレートで補える所は飛ばして、補えない売買を、直す所にする', () => {
  const rates = [{ on: day('2026-06-01'), sen: 14_000 }];
  const bought: Trade = {
    ...{ id: hex(9), lotId: hex(1), on: day('2020-01-06'), kind: 'buy' },
    ...{ quantity: 1, price: 5 },
  };
  const each = entry('ドルの株', [lot(1, { cost: 5, boughtOn: day('2026-06-01') })], {
    asset: { type: 'stock-foreign', typeChosen: true, currency: 'usd' },
    trades: [bought],
  });
  const [row] = listAssets([each], [], TODAY, false, rates).rows;
  const [first] = row?.lots ?? [];
  expect(first && rateGapOf({ entry: each, lot: first }, rates, TODAY)).toEqual({
    ...{ lacks: 'rate', on: '2020-01-06', at: { tradeId: hex(9) } },
  });
});

it('配当の、額に入れられなかったものは、理由ごとに、その年の分だけを古い月から並べる', () => {
  const of = (on: string, reason: 'count' | 'rate'): PaidDividend => ({
    ...{ entry: entry(on, []), on: day(on), found: { reason } },
  });
  const paid = [
    of('2026-09-30', 'count'),
    of('2025-03-31', 'count'),
    of('2026-03-31', 'count'),
    of('2026-06-30', 'rate'),
    of('2026-01-31', 'rate'),
  ];
  const { missing } = dividendYear([], paid, 2026, TODAY, false);
  expect(missing.count.map(({ on }) => on)).toEqual(['2026-03-31', '2026-09-30']);
  expect(missing.rate.map(({ on }) => on)).toEqual(['2026-01-31', '2026-06-30']);
  expect([missing.share, missing.past]).toEqual([[], []]);
});
