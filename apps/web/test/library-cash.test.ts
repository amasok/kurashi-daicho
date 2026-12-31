// 現金・預金の画面のまとめと入力 (docs/assets.md の「現金・預金」)。中身は架空のもの
import type { Balance, CalendarDate, Product } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ASSET_WAYS,
  type AssetWay,
  groupAssets,
  holderChoice,
  listAssets,
  staleAssets,
  staleBalances,
  withoutCash,
} from '../src/contexts/library/application/assets.ts';
import { toBalance } from '../src/contexts/library/application/balance-input.ts';
import { firstMistake, newInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import { FakeDevice, FakeLibraryServer, newAccount } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 29, 3);

const balance = (amount: number, on = '2026-12-28', checkedAt = NOW): Balance => ({
  ...{ on: day(on), amount, checkedAt },
});
const entry = (name: string, part: Partial<Product>) =>
  ({
    ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
    ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
    product: {
      ...{ format: 5, kind: 'asset', name, asset: { type: 'cash' } },
      ...{ warranties: [], documents: [], editedAt: 1 },
      ...part,
    },
  }) satisfies ProductEntry;

const LIVING = entry('生活費', {
  asset: { type: 'cash', holder: 'はると' },
  balances: [balance(999, '2026-12-01'), balance(100_000)],
});
const EMPTY = entry('へそくり', {
  asset: { type: 'cash', holder: 'みお' },
  balances: [balance(0)],
});
const UNSET = entry('旅行', {});
const STOCK = entry('ほしぞら自動車', {
  format: 1,
  asset: { type: 'stock-jp', region: '日本', sector: '輸送用機器' },
  lots: [{ id: '000000000001', holder: 'はると', quantity: 100, cost: 2000, account: '青空証券' }],
  quotes: [{ on: TODAY, price: 3000, checkedAt: NOW }],
});
const ALL = [LIVING, EMPTY, UNSET, STOCK];
const list = (chosen: readonly (string | null)[] = [], entries: readonly ProductEntry[] = ALL) =>
  listAssets(entries, chosen, TODAY, false, []);
const groups = (way: AssetWay) =>
  groupAssets(list(), way, ['はると', 'みお', null], false).map(({ name, value, share }) => [
    ...[name, value, share],
  ]);

describe('合計と内訳', () => {
  it('残高を合計に入れ、差には入れない。残高がまだのものは、0 円として足さない', () => {
    const { total, oldestBalance } = list();
    expect(total).toMatchObject({ value: 400_000, unvalued: 1, uncosted: 0 });
    expect(total.gain?.amount).toBe(100_000);
    expect(oldestBalance).toBe('2026-12-28');
  });

  it('種類・人の内訳に、割合が出る。地域などに分けられないものは、現金・預金にまとめる', () => {
    expect(groups('type')).toEqual([
      ['日本株', 300_000, 0.75],
      ['現金・預金', 100_000, 0.25],
    ]);
    expect(groups('holder')).toContainEqual(['はると', 400_000, 1]);
    for (const way of ['nisa', 'region', 'sector'] as const) {
      expect(groups(way)).toContainEqual(['現金・預金', 100_000, 0.25]);
    }
    expect(Object.keys(ASSET_WAYS)).toContain('account');
  });

  it('だれの分で選べて、しぼれる', () => {
    expect(holderChoice({ entries: ALL, holders: [] }).options).toEqual(['はると', 'みお', null]);
    const names = (chosen: string | null) => list([chosen]).rows.map((row) => row.entry.id);
    expect(names('みお')).toEqual(['へそくり']);
    expect(names(null)).toEqual(['旅行']);
    expect(list(['はると']).total.value).toBe(400_000);
  });

  it('ヒートマップから外すと、割合も現金を除いたものになる', () => {
    const left = withoutCash(list());
    expect(left.rows.map((row) => row.entry.id)).toEqual(['ほしぞら自動車']);
    expect(left.total.value).toBe(300_000);
  });
});

describe('残高の更新', () => {
  const state = (entries: readonly ProductEntry[]) => ({ entries, vaults: [] });

  it('7 日たったものと、まだないものだけを出し、値段の更新には出さない', () => {
    const old = entry('貯金', { balances: [balance(1, '2026-12-20', NOW - 8 * DAY)] });
    const all = state([LIVING, old, UNSET]);
    expect(staleBalances(all, TODAY, NOW).map((each) => [each.entry.id, each.last?.days])).toEqual([
      ['旅行', undefined],
      ['貯金', 8],
    ]);
    expect(staleAssets(all, TODAY, NOW)).toEqual([]);
  });
});

describe('入力', () => {
  it.each([
    ['0', 0],
    ['1,234,567', 1_234_567],
    ['９９９', 999],
  ])('%s 円', (amount, expected) => {
    expect(toBalance({ on: '2026-12-29', amount }, TODAY, 'jpy')).toEqual({
      on: TODAY,
      amount: expected,
    });
  });

  it.each([
    [{ amount: '-1' }, 'amount'],
    [{ amount: '' }, 'amount'],
    [{ amount: '1.5' }, 'amount'],
    [{ amount: '10000000000' }, 'amount'],
    [{ on: '2026-12-30' }, 'on'],
    [{ on: '' }, 'on'],
  ])('%j は断る', (part, field) => {
    expect(toBalance({ on: '2026-12-29', amount: '1', ...part }, TODAY, 'jpy')).toBe(field);
  });
});

describe('登録して、入れ直す', () => {
  let library: Library;
  let hanako: LibraryAccount;
  beforeEach(async () => {
    hanako = await newAccount('hanako');
    library = await new FakeDevice(new FakeLibraryServer(), ['hanako']).open(hanako);
  });
  const cashInput = (amount: string) => {
    const input = newInput('asset', TODAY);
    const { first } = input;
    if (!first) throw new Error('はじめの項目がない');
    return {
      ...{ ...input, name: '生活費', asset: { ...input.asset, type: 'cash', holder: 'はると' } },
      first: { ...first, balance: { on: '2026-12-29', amount } },
    };
  };
  const save = async (amount: string) => {
    const saved = await library.edit().save(cashInput(amount), undefined, hanako.vaults[0]?.id);
    expect(saved.status).toBe('saved');
  };
  const only = () => {
    const [found] = library.state().entries;
    if (!found) throw new Error('ない');
    return found;
  };

  it('0 円でも、空でも登録できる。打ちまちがいは、残高の欄で断る', async () => {
    expect(firstMistake(cashInput('-5'))).toEqual({ item: 'balance', id: 'amount' });
    expect(firstMistake(cashInput(''))).toBeNull();
    await save('0');
    const { product } = only();
    expect(product).toMatchObject({
      ...{ format: 5, asset: { type: 'cash', holder: 'はると' } },
      balances: [{ on: '2026-12-29', amount: 0 }],
    });
    expect(product.lots).toBeUndefined();
  });

  it('見せていた残高が変わっていたら、書かない', async () => {
    await save('100');
    const { id, product } = only();
    const [seen] = product.balances ?? [];
    if (!seen) throw new Error('残高がない');
    expect(
      await library.entries.editBalance(id, seen, { on: TODAY, amount: 200 }, 'jpy'),
    ).toBeNull();
    expect(await library.entries.removeBalance(id, seen)).toBe('changed');
    expect(only().product.balances?.map(({ amount }) => amount)).toEqual([200]);
  });
});
