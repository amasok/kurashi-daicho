// ドルの口座の、まとめ・入力・書き出し・前といま (docs/assets.md の「現金・預金」)。中身もレートも架空のもの
import {
  type Balance,
  type CalendarDate,
  editedByAgent,
  type Product,
} from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { beforeEach, describe, expect, it } from 'vitest';
import { filterChoice, keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import {
  countWithoutYen,
  groupAssets,
  listAssets,
} from '../src/contexts/library/application/assets.ts';
import { toBalance } from '../src/contexts/library/application/balance-input.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { missingBalances, missingLots } from '../src/contexts/library/application/missing.ts';
import {
  firstMistake,
  newInput,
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
const RATES: readonly UsdRate[] = [{ on: day('2026-12-28'), sen: 16_000 }];
const balance = (amount: number, on = '2026-12-28'): Balance => ({
  ...{ on: day(on), amount, checkedAt: 1 },
});
const product = (name: string, part: Partial<Product>): Product => ({
  ...{ format: 5, kind: 'asset', name, asset: { type: 'cash' } },
  ...{ warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const entry = (made: Product) =>
  ({
    ...{ id: made.name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
    ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null, product: made },
  }) satisfies ProductEntry;

const USD = { type: 'cash', currency: 'usd', holder: 'みお' } as const;
const DOLLARS = product('ドルの口座', {
  asset: USD,
  balances: [balance(1000, '2026-12-01'), balance(1250.55)],
});
const YEN = product('生活費', {
  asset: { type: 'cash', holder: 'はると' },
  balances: [balance(99_912)],
});
const UNSET = product('旅行のドル', { asset: USD });
const ALL = [DOLLARS, YEN, UNSET].map(entry);
const list = (rates = RATES) => listAssets(ALL, [], TODAY, false, rates);

describe('お金のまとめ', () => {
  it('いまのレートで円にして、合計・内訳・割合・だれの分に入れる。差には入れない', () => {
    const { total, rows, dollar } = list();
    // 1250.55 × 160 = 200,088
    expect(total).toMatchObject({ value: 300_000, cost: undefined, gain: undefined });
    expect(total).toMatchObject({ unvalued: 1, uncosted: 0, unrated: 0 });
    expect(dollar?.rate?.sen).toBe(16_000);
    expect(rows[0]).toMatchObject({ total: { value: 200_088 }, dollars: { value: 125_055 } });
    const holders = groupAssets(list(), 'holder', ['はると', 'みお'], false);
    expect(holders.map(({ name, value }) => [name, value])).toEqual([
      ['みお', 200_088],
      ['はると', 99_912],
    ]);
    expect(listAssets(ALL, ['みお'], TODAY, false, RATES).total.value).toBe(200_088);
    expect(missingLots(rows, total).uncosted).toEqual([]);
  });

  it('レートがなければ、0 円とみなさず、入れていない数が分かる。残高のない口座とは分ける', () => {
    const found = list([]);
    expect(found.total).toMatchObject({ value: 99_912, unvalued: 2 });
    expect(countWithoutYen(found.rows)).toBe(1);
    // 持ち分が 2 つある銘柄も、1 つと数える
    const stock = product('あおぞら海外', {
      ...{ format: 2, asset: { type: 'stock-foreign', currency: 'usd' } },
      lots: ['1', '2'].map((id) => ({ id: id.padStart(12, '0'), quantity: 1 })),
      quotes: [{ on: TODAY, price: 200, checkedAt: 1 }],
    });
    const both = listAssets([...ALL, entry(stock)], [], TODAY, false, []);
    expect(countWithoutYen(both.rows)).toBe(2);
    const { empty, oldest } = missingBalances(found);
    expect(empty.map(({ id }) => id)).toEqual(['旅行のドル']);
    expect(oldest.map(({ id }) => id)).toEqual(['生活費']);
    const only = listAssets([entry(DOLLARS)], [], TODAY, false, []);
    expect(only.total.value).toBeUndefined();
    expect(only.oldestBalance).toBeUndefined();
    expect(missingBalances(only)).toEqual({ empty: [], oldest: [] });
  });

  it('「ドル建て」だけにしぼれる', () => {
    const assetFilter = { currency: ['ドル建て'] };
    const { fields, chosen } = filterChoice({ entries: ALL, assetFilter });
    expect(
      fields.find(({ field }) => field === 'currency')?.options.map(({ value }) => value),
    ).toEqual(expect.arrayContaining(['円建て', 'ドル建て']));
    const keeps = keeperOf({ filter: chosen, query: '' });
    const { rows } = listAssets(ALL, [], TODAY, false, RATES, keeps);
    expect(rows.map((row) => row.entry.id)).toEqual(['ドルの口座', '旅行のドル']);
  });
});

describe('入力', () => {
  const read = (amount: string, currency: 'jpy' | 'usd') =>
    toBalance({ on: TODAY, amount }, TODAY, currency);

  it.each([
    ['0', 0],
    ['1,250.5', 1250.5],
    ['$1250.55', 1250.55],
    ['１２．３４ドル', 12.34],
  ])('%s ドル', (amount, expected) => {
    expect(read(amount, 'usd')).toEqual({ on: TODAY, amount: expected });
  });

  it.each(['-1', '', '1.005', '12.3.4', '¥100', '100円', '10000000000'])(
    'ドルの %s は断る',
    (amount) => {
      expect(read(amount, 'usd')).toBe('amount');
    },
  );
  it('円の口座では、ドルの印と小数を断る', () => {
    for (const amount of ['$100', '100ドル', '12.5']) expect(read(amount, 'jpy')).toBe('amount');
  });
});

it('書き出しと、前といまの残高に、ドルと書く。隠している間は、ドルも出さない', async () => {
  const { csv } = await exportedBy(
    exportProducts(personalOnly([{ id: 'a', product: DOLLARS }]), Date.parse(TODAY), () =>
      Promise.reject(new Error('書類はない')),
    ),
  );
  expect(csv).toContain('ドル建て');
  expect(csv).toContain('2026-12-01 1000 ドル\n2026-12-28 1250.55 ドル');
  const after = { ...DOLLARS, balances: [balance(1000, '2026-12-01'), balance(1300)] };
  const asked = ['ask:balance:2026-12-28'];
  const edited = editedByAgent(DOLLARS, after, '架空の係', 5, undefined, asked);
  expect(changedRows(edited, false).rows).toMatchObject([
    { before: '1,250.55ドル', now: '1,300ドル' },
  ]);
  expect(JSON.stringify(changedRows(edited, true).rows)).not.toMatch(/1,250|1,300/);
});

describe('登録して、入れ直す', () => {
  let library: Library;
  let hanako: LibraryAccount;
  beforeEach(async () => {
    hanako = await newAccount('hanako');
    library = await new FakeDevice(new FakeLibraryServer(), ['hanako']).open(hanako);
  });
  const cashInput = (amount: string, currency: 'jpy' | 'usd') => {
    const input = newInput('asset', TODAY);
    if (!input.first) throw new Error('はじめの項目がない');
    return {
      ...{ ...input, name: '生活費', asset: { ...input.asset, type: 'cash', currency } },
      first: { ...input.first, balance: { on: '2026-12-29', amount } },
    };
  };
  const only = () => {
    const [found] = library.state().entries;
    if (!found) throw new Error('ない');
    return found;
  };
  const save = async (input: ReturnType<typeof cashInput>) => {
    const saved = await library.edit().save(input, undefined, hanako.vaults[0]?.id);
    expect(saved.status).toBe('saved');
  };

  it('ドルの口座として残り、ほかを直しても通貨は消えない。円の口座の形は変わらない', async () => {
    expect(firstMistake(cashInput('1.005', 'usd'))).toEqual({ item: 'balance', id: 'amount' });
    await save(cashInput('1250.55', 'usd'));
    const { id, product } = only();
    const made = product as Product;
    expect(made).toMatchObject({ format: 5, balances: [{ on: '2026-12-29', amount: 1250.55 }] });
    expect(made.asset).toEqual({ type: 'cash', currency: 'usd' });
    const input = toInput(made);
    const edited = { ...input, asset: { ...input.asset, holder: 'みお' } };
    expect((await library.edit(id).save(edited)).status).toBe('saved');
    expect(only().product.asset).toEqual({ type: 'cash', currency: 'usd', holder: 'みお' });
  });

  it('円の口座の記録に、通貨は入らない', async () => {
    await save(cashInput('100', 'jpy'));
    expect(only().product.asset).toEqual({ type: 'cash' });
  });

  it('打っている間に口座の通貨が替わっていたら、書かない', async () => {
    await save(cashInput('', 'usd'));
    const { id } = only();
    const given = { on: TODAY, amount: 350_000 };
    expect(await library.entries.addBalance(id, given, 'jpy')).toBe('changed');
    expect(only().product.balances).toBeUndefined();
    expect(await library.entries.addBalance(id, given, 'usd')).toBeNull();
  });
});
