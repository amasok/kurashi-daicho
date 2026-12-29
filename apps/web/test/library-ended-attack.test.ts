// 解約した契約が、お金の画面と一覧の絞り込みから外れるかを、壊しにいく側のテスト。中身は架空のもの
import type { CalendarDate } from '@torisetsu/domain/library';
import { expect, it } from 'vitest';
import {
  filterKinds,
  listDisposed,
  listMoney,
  listProducts,
} from '../src/contexts/library/application/lists.ts';
import { hasMoney, type ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-27');
const entry = (name: string, part: object): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1 },
  ...{ locked: null, waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, name, warranties: [], documents: [], editedAt: 1 },
    payments: [{ id: 'p', name: '月額' }],
    history: [{ id: 'h', on: day('2026-01-01'), paymentId: 'p', amount: 1000, every: 1 }],
    ...part,
  },
});

it('解約した契約は、合計・払っているもの・金額の変化・メニューの「お金」に入らない', () => {
  const ended = entry('前の回線', { kind: 'contract', disposedOn: TODAY });
  const items = listProducts([ended], TODAY);
  expect(listMoney(items, TODAY)).toMatchObject({ monthly: 0, yearly: 0, paying: [], changes: [] });
  expect(items).toEqual([]);
  expect(hasMoney([ended])).toBe(false);
});

it('解約した契約しかなくても、「契約」で絞れる', () => {
  const disposed = listDisposed([entry('前の回線', { kind: 'contract', disposedOn: TODAY })]);
  expect(filterKinds([], disposed)).toEqual(['contract']);
});
