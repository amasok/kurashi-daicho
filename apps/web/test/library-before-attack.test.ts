// 前といまの表示を壊しにいく。金額を隠す設定。中身は架空のもの
import { editedByAgent, markSeen, type Product } from '@torisetsu/domain/library';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentNote } from '../src/contexts/library/ui/agent-note.tsx';
import { HiddenAmountsProvider } from '../src/contexts/library/ui/amount.tsx';
import { changedRows } from '../src/contexts/library/ui/changed-text.ts';

const [A, B] = ['00000000000a', '00000000000b'] as const;
const uuid = '00000000-0000-4000-8000-000000000001';
const DAY = '2026-12-01';
const base = { format: 1, name: '架空のもの', warranties: [], documents: [], editedAt: 1 };
const make = (fields: object) => ({ ...base, ...fields }) as unknown as Product;
const asset = (type: object, fields: object = {}) =>
  make({ kind: 'asset', asset: type, ...fields });
const stockType = { type: 'stock-jp' };
const usdType = { type: 'stock-foreign', currency: 'usd' };
const lot = { id: A, quantity: 100, cost: 2000 };

const shown = (product: Product, hides: boolean) =>
  renderToStaticMarkup(
    createElement(
      HiddenAmountsProvider,
      { value: hides },
      createElement(AgentNote as unknown as FunctionComponent<object>, {
        ...{ library: {}, entry: { id: 'p', product }, disabled: false, onDone: () => undefined },
      }),
    ),
  );

/** 隠す数だけを替えた 2 つの書き換え。`from` も同じ数で作る */
type Make = (secret: number) => readonly [from: Product, to: Product];
const changed = (from: Product, change: object, others: string[] = []) =>
  [from, editedByAgent(from, { ...from, ...change }, '架空の係', 5, undefined, others)] as const;
/** 1 件の並びを、前は `before`、いまは数を入れたものにする */
const list = (
  name: string,
  before: (n: number) => object,
  after: (n: number) => object,
  of: (fields: object) => Product = make,
): Record<'change' | 'add' | 'remove', Make> => ({
  change: (n) => changed(of({ [name]: [before(n)] }), { [name]: [after(n)] }),
  add: (n) => changed(of({ [name]: [] }), { [name]: [after(n)] }),
  remove: (n) => changed(of({ [name]: [before(n)] }), { [name]: [] }),
});

const contract = (fields: object) => make({ kind: 'contract', ...fields });
const LISTS: Record<string, Record<'change' | 'add' | 'remove', Make>> = {
  金額の記録: list(
    'history',
    (n) => ({ id: uuid, on: DAY, amount: n + 1 }),
    (n) => ({ id: uuid, on: DAY, amount: n + 2 }),
    contract,
  ),
  ローン: list(
    'payments',
    (n) => ({ id: uuid, name: '返済', loan: { balance: n + 1, on: DAY, rate: n + 3 } }),
    (n) => ({ id: uuid, name: '返済', loan: { balance: n + 2, on: DAY, rate: n + 4 } }),
    contract,
  ),
  買った記録: list(
    'purchases',
    (n) => ({ id: uuid, on: DAY, price: n + 1 }),
    (n) => ({ id: uuid, on: DAY, price: n + 2 }),
    (fields) => make({ kind: 'supply', ...fields }),
  ),
  持ち分: list(
    'lots',
    (n) => ({ id: A, quantity: n + 1, cost: n + 2 }),
    (n) => ({ id: A, quantity: n + 3, cost: n + 4 }),
    (fields) => asset(stockType, fields),
  ),
  ドルの持ち分: list(
    'lots',
    (n) => ({ id: A, quantity: n + 1, cost: n + 2 }),
    (n) => ({ id: A, quantity: n + 3, cost: n + 4 }),
    (fields) => asset(usdType, { format: 2, ...fields }),
  ),
  金: list(
    'lots',
    (n) => ({ id: A, quantity: n + 1, weight: 100, cost: n + 2 }),
    (n) => ({ id: A, quantity: n + 3, weight: 500, cost: n + 4 }),
    (fields) => asset({ type: 'gold' }, fields),
  ),
  積立: list(
    'lots',
    (n) => ({ ...lot, plans: [{ from: '2026-10', day: 5, amount: n + 100 }] }),
    (n) => ({ ...lot, plans: [{ from: '2026-11', day: 5, amount: n + 200 }] }),
    (fields) => asset({ type: 'fund', per: 10_000 }, fields),
  ),
  売買: list(
    'trades',
    (n) => ({ id: B, lotId: A, on: DAY, kind: 'buy', quantity: n + 1, price: n + 2 }),
    (n) => ({ id: B, lotId: A, on: DAY, kind: 'adjust', quantity: n + 3, cost: n + 4 }),
    (fields) => asset(stockType, { lots: [lot], ...fields }),
  ),
  分割: list(
    'stockSplits',
    (n) => ({ id: B, on: DAY, from: 1, to: n + 1 }),
    (n) => ({
      ...{ id: B, on: DAY, from: n + 2, to: n + 3, done: true },
      lots: [{ id: A, quantity: n + 4 }],
    }),
    (fields) => asset(stockType, { lots: [{ ...lot, holder: 'はると' }], ...fields }),
  ),
  配当の予定: list(
    'dividends',
    (n) => ({ id: B, month: 3, amount: n + 1, checkedAt: 1 }),
    (n) => ({ id: B, month: 3, amount: n + 2, checkedAt: 2 }),
    (fields) => asset(stockType, fields),
  ),
  入った配当: list(
    'dividendLog',
    (n) => ({ id: B, on: DAY, amount: n + 1, received: n + 2 }),
    (n) => ({ id: B, on: DAY, amount: n + 3, received: n + 4 }),
    (fields) => asset(usdType, { format: 2, ...fields }),
  ),
  ...Object.fromEntries(
    ['amount', 'percent', 'yearly'].map((kind) => {
      const benefit = (n: number) => ({
        ...{ id: B, name: '架空の券', kind, months: [3], spend: n + 1, cap: n + 2 },
        steps: [{ quantity: n + 3, value: kind === 'percent' ? (n % 90) + 4 : n + 4 }],
      });
      return [
        `優待 ${kind}`,
        list(
          'benefits',
          benefit,
          (n) => benefit(n + 4),
          (fields) => asset(stockType, fields),
        ),
      ];
    }),
  ),
};

const CASES: readonly (readonly [string, Make])[] = [
  ...Object.entries(LISTS).flatMap(([name, kinds]) =>
    Object.entries(kinds).map(([how, each]) => [`${name} ${how}`, each] as const),
  ),
  ['買った値段', (n) => changed(make({ price: n + 1 }), { price: n + 2 })],
  [
    '手放した額',
    (n) =>
      changed(make({ disposal: { how: 'sold', amount: n + 1 } }), {
        disposal: { how: 'sold', amount: n + 2 },
      }),
  ],
  [
    '配当性向',
    (n) =>
      changed(asset({ ...stockType, payoutRatio: n % 90 }), {
        asset: { ...stockType, payoutRatio: (n % 90) + 1 },
      }),
  ],
  [
    '債券の利率',
    (n) => {
      const bond = (rate: number) => ({
        type: 'bond',
        bond: { rate, months: [6], maturesOn: '2030-06-15' },
      });
      return changed(asset(bond(n + 1)), { asset: bond(n + 2) });
    },
  ],
  [
    '残高',
    (n) =>
      changed(
        asset({ type: 'savings' }, { balances: [{ on: DAY, amount: n + 1, checkedAt: 1 }] }),
        {
          balances: [{ on: DAY, amount: n + 2, checkedAt: 2 }],
        },
      ),
  ],
  [
    '値段',
    (n) =>
      changed(asset(stockType, { quotes: [{ on: DAY, price: n + 1, checkedAt: 1 }] }), {
        quotes: [{ on: DAY, price: n + 2, checkedAt: 2 }],
      }),
  ],
];

describe('金額を隠す', () => {
  it.each(CASES)('%s: 隠した数が違っても、同じ画面になる', (_label, each) => {
    const [small, large] = [each(21), each(873)].map(([, to]) => to);
    if (!small || !large) throw new Error('作れない');
    expect(shown(small, false)).not.toBe(shown(large, false));
    expect(shown(small, false)).not.toContain('残せませんでした');
    expect(changedRows(small, false).rows.length).toBeGreaterThan(0);
    expect(shown(small, true)).toBe(shown(large, true));
  });
});

describe('確かめた後', () => {
  it('人が確かめた後は、前といまを出さない', () => {
    const [, to] = changed(make({ note: 'まえ' }), { note: 'いま' });
    expect(shown(markSeen(to), false)).not.toContain('まえ');
  });
});
