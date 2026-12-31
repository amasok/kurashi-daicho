// MMF の、まとめ・税金・見込みと実績・入力・書き出し・前といま (docs/assets.md の「MMF」)。中身もレートも架空のもの
import {
  type Asset,
  type Balance,
  type CalendarDate,
  editedByAgent,
  type Product,
} from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { beforeEach, describe, expect, it } from 'vitest';
import { filterChoice, keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import { toMmf } from '../src/contexts/library/application/asset-input.ts';
import {
  groupAssets,
  listAssets,
  staleAssets,
  staleBalances,
  withoutCash,
} from '../src/contexts/library/application/assets.ts';
import { dividendYear, listPaid } from '../src/contexts/library/application/dividend-year.ts';
import { comingMonths, dividendRows } from '../src/contexts/library/application/dividends.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { gainTaxIn } from '../src/contexts/library/application/gain-tax.ts';
import { gapOf, missingLots, rateGapOf } from '../src/contexts/library/application/missing.ts';
import {
  firstMistake,
  newInput,
  type ProductInput,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import { changedRows } from '../src/contexts/library/ui/changed-text.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  newAccount,
  personalOnly,
} from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const RATES: readonly UsdRate[] = [
  { on: day('2026-12-01'), sen: 15_000 },
  { on: day('2026-12-28'), sen: 16_000 },
];
const balance = (amount: number, on = '2026-12-28'): Balance => ({
  ...{ on: day(on), amount, checkedAt: 1 },
});
const entry = (name: string, part: Partial<Product>) =>
  ({
    ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
    ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
    product: {
      ...{ format: 6, kind: 'asset', name, asset: { type: 'mmf' } },
      ...{ warranties: [], documents: [], editedAt: 1 },
      ...part,
    },
  }) satisfies ProductEntry;
const USD = { type: 'mmf', currency: 'usd', holder: 'みお' } as const;
const PAID = { yen: 150_000, on: day('2026-12-01'), balance: 1000 };
/** 1,000 ドルを 150,000 円で買い、10 ドルの分配金 (1,600 円) が再投資された */
const KNOWN = entry('ほしぞら外貨 MMF', {
  asset: { ...USD, paid: PAID, yieldRate: 12_000 },
  balances: [balance(1000, '2026-12-01'), balance(1010)],
  dividendLog: [{ id: '000000000001', on: day('2026-12-28'), amount: 12.55, received: 10 }],
});
const PLAIN = entry('みなも MMF', {
  asset: { type: 'mmf', holder: 'はると' },
  balances: [balance(50_000)],
});
const MOVED = entry('こもれび MMF', {
  asset: { ...USD, paid: PAID },
  balances: [balance(1000, '2026-12-01'), balance(1500)],
});
const ALL = [KNOWN, PLAIN];
const list = (entries: readonly ProductEntry[] = ALL, rates = RATES) =>
  listAssets(entries, [], TODAY, false, rates);

describe('お金のまとめ', () => {
  it('残高を合計・種類・だれの分に入れ、払った額のあるものだけに差を出す', () => {
    const { total, rows } = list();
    // 1,010 × 160 = 161,600。取得額は 150,000 + 10 × 160
    expect(total).toMatchObject({ value: 211_600, cost: 151_600, uncosted: 1, unvalued: 0 });
    expect(total.gain).toMatchObject({ amount: 10_000 });
    expect(missingLots(rows, total).uncosted.map((each) => each.entry.id)).toEqual(['みなも MMF']);
    const names = (way: 'type' | 'holder') =>
      groupAssets(list(), way, ['はると', 'みお'], false).map(({ name, value }) => [name, value]);
    expect(names('type')).toEqual([['MMF', 211_600]]);
    expect(names('holder')).toEqual([
      ['みお', 161_600],
      ['はると', 50_000],
    ]);
  });

  it('入出金で残高が変わった後の、古い取得額では差を出さず、わけを伝える', () => {
    const { total, rows } = list([MOVED]);
    expect(total).toMatchObject({ value: 240_000, gain: undefined, uncosted: 1 });
    expect(gainTaxIn(rows)?.taxed).toBeUndefined();
    const gaps = [MOVED, PLAIN].map((each) => {
      const [lot] = missingLots(list([each]).rows, list([each]).total).uncosted;
      return lot && gapOf(lot, TODAY);
    });
    expect(gaps).toEqual([
      { lacks: 'paid-moved', at: 'edit' },
      { lacks: 'paid', at: 'edit' },
    ]);
  });

  it('レートのない日を、確かめずに名指ししない。画面で直せないので、直す所も示さない', () => {
    const later = {
      ...KNOWN.product,
      dividendLog: [
        { id: '000000000001', on: day('2026-12-02'), amount: 5, received: 4 },
        { id: '000000000002', on: day('2026-12-20'), amount: 8, received: 6 },
      ],
    };
    const [row] = list([{ ...KNOWN, product: later }]).rows;
    const [lot] = row?.lots ?? [];
    if (!row || !lot) throw new Error('ない');
    const item = { entry: row.entry, lot };
    expect(gapOf(item, TODAY)).toEqual({ lacks: 'rate', on: undefined, at: undefined });
    expect(rateGapOf(item, RATES.slice(0, 1), TODAY)).toEqual({
      ...{ lacks: 'rate', on: '2026-12-20', at: undefined },
    });
  });

  it('いま売ったときの税は 20.315 %。区分を選べないので、区分のないものとしては数えない', () => {
    expect(gainTaxIn(list().rows)).toMatchObject({
      taxed: { gain: 10_000, tax: 2031, unwrapped: [] },
      others: [],
    });
  });

  it('円建て・ドル建てでしぼれ、現金・預金ではないので図に残る', () => {
    const names = (currency: string) => {
      const { chosen } = filterChoice({ entries: ALL, assetFilter: { currency: [currency] } });
      const keeps = keeperOf({ filter: chosen, query: '' });
      return listAssets(ALL, [], TODAY, false, RATES, keeps).rows.map((row) => row.entry.id);
    };
    expect(names('ドル建て')).toEqual(['ほしぞら外貨 MMF']);
    expect(names('円建て')).toEqual(['みなも MMF']);
    expect(withoutCash(list()).rows).toHaveLength(2);
  });

  it('残高は 7 日ごとに確かめ直し、値段の更新には出さない', () => {
    const state = { entries: ALL, vaults: [] };
    const now = Date.UTC(2026, 11, 29, 3);
    expect(staleBalances(state, TODAY, now)).toHaveLength(2);
    expect(staleAssets(state, TODAY, now)).toEqual([]);
  });
});

describe('分配金', () => {
  it('利回りからの見込みを毎月に出し、同じ月の実績とは、2 度数えない', () => {
    const rows = dividendRows(list());
    const months = comingMonths(rows, TODAY, false);
    // 1,010 ドル × 12 % ÷ 12 = 10.10 ドル。今月は実績があるので、来年の 1 月から
    expect(months).toHaveLength(12);
    const paid = listPaid(ALL, [], TODAY, RATES, () => true);
    const { months: year } = dividendYear(rows, paid, 2026, TODAY, true);
    const [december] = year.filter(({ month }) => month === 12);
    // 手取りの 10 ドルを、入った日のレートで
    expect(december).toMatchObject({ paid: 1600, planned: 0 });
  });

  it('利回りがなければ、見込みを出さない', () => {
    expect(comingMonths(dividendRows(list([PLAIN])), TODAY, false)).toEqual([]);
  });
});

describe('入力', () => {
  const read = (yieldRate: string, paidYen: string, before?: Asset, rebindsPaid = false) =>
    toMmf({ yieldRate, paidYen, rebindsPaid }, before);
  const before: Asset = { ...USD, paid: PAID, yieldRate: 4200 };

  it('触っていない欄は渡さず、空にした欄は消す。同じ額でも、選べば、いまの残高の分にする', () => {
    expect(read('4.2', '150000', before)).toEqual({});
    expect(read('', '', before)).toEqual({ yieldRate: null, paidYen: null });
    expect(read('４．２５', '１６０，０００', before)).toEqual({
      yieldRate: 4250,
      paidYen: 160_000,
    });
    expect(read('4.2', '150000', before, true)).toEqual({ paidYen: 150_000 });
    expect(read('', '')).toEqual({});
  });

  it.each([
    ['-1', '', 'yieldRate'],
    ['1.23456', '', 'yieldRate'],
    ['101', '', 'yieldRate'],
    ['', '$100', 'paidYen'],
    ['', '0', 'paidYen'],
    ['', '1.5', 'paidYen'],
  ])('利回り %s と払った額 %s は断る', (rate, yen, field) => {
    expect(read(rate, yen)).toBe(field);
  });
});

it('書き出しと、前といまに、利回りと払った額を書く。隠している間は、額を出さない', async () => {
  const { product } = KNOWN;
  const { csv } = await exportedBy(
    exportProducts(personalOnly([{ id: 'a', product }]), Date.parse(TODAY), () =>
      Promise.reject(new Error('書類はない')),
    ),
  );
  for (const text of ['MMF', '年の利回り 12 %', '円で払った額 150000 円 (2026-12-01 の残高の分)']) {
    expect(csv).toContain(text);
  }
  const asset = { ...product.asset, yieldRate: 4200, paid: { ...PAID, yen: 163_000 } };
  const edited = editedByAgent(product, { ...product, asset }, '架空の係', 5);
  const shown = JSON.stringify(changedRows(edited, false).rows);
  expect(shown).toMatch(/150,000円.*163,000円/);
  expect(JSON.stringify(changedRows(edited, true).rows)).not.toMatch(/150,000|163,000/);
});

describe('登録して、直す', () => {
  let library: Library;
  let hanako: LibraryAccount;
  beforeEach(async () => {
    hanako = await newAccount('hanako');
    library = await new FakeDevice(new FakeLibraryServer(), ['hanako']).open(hanako);
  });
  const mmfInput = (amount: string, part: Partial<ProductInput['asset']> = {}): ProductInput => {
    const input = newInput('asset', TODAY);
    if (!input.first) throw new Error('はじめの項目がない');
    return {
      ...{ ...input, name: 'ほしぞら MMF' },
      asset: { ...input.asset, type: 'mmf', currency: 'usd', ...part },
      first: { ...input.first, balance: { on: TODAY, amount } },
    };
  };
  const only = () => {
    const [found] = library.state().entries;
    if (!found) throw new Error('ない');
    return { id: found.id, product: found.product as Product };
  };
  const save = async (input: ProductInput, id?: string) => {
    const saved = await library
      .edit(id)
      .save(input, undefined, id ? undefined : hanako.vaults[0]?.id);
    expect(saved.status).toBe('saved');
  };

  it('残高だけで登録でき、後から利回りと払った額を足せる', async () => {
    await save(mmfInput('1000.5'));
    const { id, product } = only();
    expect(product).toMatchObject({ format: 6, asset: { type: 'mmf', currency: 'usd' } });
    expect(product.asset).toEqual({ type: 'mmf', currency: 'usd' });
    const input = toInput(product);
    await save({ ...input, asset: { ...input.asset, yieldRate: '4.2', paidYen: '150,000' } }, id);
    expect(only().product.asset).toEqual({
      ...{ type: 'mmf', currency: 'usd', yieldRate: 4200 },
      paid: { yen: 150_000, on: TODAY, balance: 1000.5 },
    });
    // ほかを直しても、払った額は結び付け直さない
    const added = { on: day('2026-12-29'), amount: 2000 };
    expect(await library.entries.addBalance(id, added, 'usd')).toBeNull();
    const again = toInput(only().product);
    await save({ ...again, asset: { ...again.asset, holder: 'みお' } }, id);
    expect(only().product.asset?.paid?.balance).toBe(1000.5);
  });

  it('残高がなければ、払った額は入れられない', () => {
    expect(firstMistake(mmfInput('', { paidYen: '100' }))).toEqual({ item: 'paidYen' });
    expect(firstMistake(mmfInput('0', { paidYen: '100' }))).toEqual({ item: 'paidYen' });
    expect(firstMistake(mmfInput('10', { paidYen: '100' }))).toBeNull();
  });
});
