// 現金・預金の画面のまとめ・しぼり込み・書き出し・2 台を、壊しにいく側から確かめる。中身は架空のもの
import type { Balance, CalendarDate, Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { filterChoice, keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import {
  holderChoice,
  listAssets,
  staleAssets,
  staleBalances,
} from '../src/contexts/library/application/assets.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { newInput } from '../src/contexts/library/application/product-input.ts';
import { askedAssets } from '../src/contexts/library/application/plan-input.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  newAccount,
  only,
  personalOnly,
} from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const NOW = Date.UTC(2026, 11, 29, 3);
const balance = (amount: number, on = '2026-12-28'): Balance => ({
  ...{ on: day(on), amount, checkedAt: NOW },
});
const cash = (name: string, part: Partial<Product> = {}): Product => ({
  ...{ format: 5, kind: 'asset', name, asset: { type: 'cash', holder: 'はると' } },
  ...{ warranties: [], documents: [], editedAt: 1, balances: [balance(1000)] },
  ...part,
});
const entry = (product: Product, locked: ProductEntry['locked'] = null): ProductEntry => ({
  ...{ id: product.name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
});
const EXTRA = {
  lots: [{ id: '000000000001', holder: 'みお', account: '青空証券', quantity: 100, cost: 2000 }],
  quotes: [{ on: TODAY, price: 3000, checkedAt: NOW }],
} satisfies Partial<Product>;

describe('共有の相手が作った、持ち分も入った記録', () => {
  const entries = [entry(cash('生活費', EXTRA))];

  it('額も持ち主も、残高のほうだけを使い、値段の更新には出さない', () => {
    const { total, rows } = listAssets(entries, [], TODAY, false, []);
    expect(total).toMatchObject({ value: 1000, cost: undefined, unvalued: 0, uncosted: 0 });
    expect(rows[0]?.lots.map(({ holder }) => holder)).toEqual(['はると']);
    expect(holderChoice({ entries, holders: [] }).options).toEqual([]);
    const state = { entries, vaults: [] };
    expect(staleAssets(state, TODAY, NOW)).toEqual([]);
    expect(askedAssets(state, TODAY)).toEqual([]);
  });
});

describe('新しい版が書いた現金・預金', () => {
  it('合計にも、残高の更新にも入れない', () => {
    const entries = [entry(cash('生活費'), 'newer')];
    expect(listAssets(entries, [], TODAY, false, []).total.value).toBeUndefined();
    expect(staleBalances({ entries, vaults: [] }, TODAY, NOW)).toEqual([]);
  });
});

describe('しぼり込みと、金額を隠すとき', () => {
  const entries = [
    entry(cash('あ口座', { nickname: 'ふだん用' })),
    entry(cash('や口座', { balances: [balance(9000)] })),
  ];

  it('口座の呼び名でしぼれて、合計もその分になる', () => {
    const choice = filterChoice({ entries, assetFilter: {} });
    const account = choice.fields.find(({ field }) => field === 'account');
    expect(account?.options.map(({ value }) => value).sort()).toEqual(['ふだん用', 'や口座']);
    const keeps = keeperOf({ filter: { account: ['ふだん用'] }, query: '' });
    expect(listAssets(entries, [], TODAY, false, [], keeps).total.value).toBe(1000);
    const byHolder = keeperOf({ filter: {}, query: 'はると' });
    expect(listAssets(entries, [], TODAY, false, [], byHolder).rows).toHaveLength(2);
  });

  it('隠しているときは、額の順にしない', () => {
    const names = (isHidden: boolean) =>
      listAssets(entries, [], TODAY, isHidden, []).rows.map(({ entry: { id } }) => id);
    expect(names(false)).toEqual(['や口座', 'あ口座']);
    expect(names(true)).toEqual(['あ口座', 'や口座']);
  });
});

describe('書き出し', () => {
  const read = () => Promise.reject(new Error('ファイルはない'));
  const exported = (product: Product) =>
    exportedBy(exportProducts(personalOnly([{ id: product.name, product }]), NOW, read));

  it('残高を日付の順に入れる', async () => {
    const { csv } = await exported(
      cash('生活費', { balances: [balance(2), balance(0, '2026-11-01')] }),
    );
    expect(csv).toContain('"2026-11-01 0 円\n2026-12-28 2 円"');
  });

  it('新しい版の記録の残高は、表に円として書かない', async () => {
    const newer = { ...cash('生活費', { balances: [balance(77_777)] }), format: 6 };
    const { csv } = await exported(newer as unknown as Product);
    expect(csv).not.toContain('77777');
  });
});

describe('2 台でオフラインのまま残高を入れる', () => {
  it('別の日は両方残り、同じ日は後で入れたほうになる', async () => {
    const server = new FakeLibraryServer();
    const hanako = await newAccount('hanako');
    const first = await new FakeDevice(server, ['hanako']).open(hanako);
    const blank = newInput('asset', TODAY);
    const made = { ...blank, name: '生活費', asset: { ...blank.asset, type: 'cash' } };
    const saved = await first.edit().save(made, undefined, hanako.vaults[0]?.id);
    expect(saved.status).toBe('saved');
    await first.sync();
    const second = await new FakeDevice(server, ['hanako']).open(hanako);
    await second.sync();
    const { id } = only(first);

    server.offline = true;
    expect(
      await first.entries.addBalance(id, { on: day('2026-12-01'), amount: 100 }, 'jpy'),
    ).toBeNull();
    expect(only(first).product).toMatchObject({ format: 5 });
    await first.entries.addBalance(id, { on: day('2026-12-02'), amount: 200 }, 'jpy');
    await second.entries.addBalance(id, { on: day('2026-12-03'), amount: 300 }, 'jpy');
    server.offline = false;
    for (const library of [first, second, first, second]) await library.sync({ resend: true });

    const amounts = (library: typeof first) =>
      only(library).product.balances?.map(({ amount }) => amount);
    expect(amounts(first)).toEqual([100, 200, 300]);
    expect(amounts(second)).toEqual([100, 200, 300]);
  });
});
