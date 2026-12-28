// 家にある量が重なったときと、まだ確かめていないときに、画面に出す文 (docs/supplies.md)。値は架空のもの
import { type Conflict, parseCalendarDate, type Product } from '@torisetsu/domain/library';
import { expect, it } from 'vitest';
import { showsAmount, sideText, uncheckedText } from '../src/contexts/library/ui/messages.ts';

const on = parseCalendarDate('2026-12-01');
if (!on) throw new Error('暦にない日');
const stock = { id: '000000000001', on, quantity: 3, unit: '本' };

it('日と量と、「そのまま」にした量を出す', () => {
  const mine = { ...stock, extra: 2 };
  const conflict: Conflict = { key: 'stock:1', item: 'stock', mine, theirs: undefined };
  expect(sideText(conflict, 'mine')).toMatch(
    /12月1日に、家に 3 本\n買った記録より 2 本 多いのを、そのままにした$/,
  );
  expect(sideText(conflict, 'theirs')).toBe('なし');
  expect(showsAmount(conflict)).toBe(false);
});

it('エージェントが入れて、まだ確かめていないものを、名前で出す', () => {
  const unchecked = ['stock:000000000001', 'stock:000000000002'];
  const product: Product = {
    ...{ format: 1, kind: 'supply', name: '架空の洗剤', warranties: [], documents: [] },
    ...{ editedAt: 1, stocks: [stock] },
    agent: { name: 'お手伝い', at: 1, action: 'edited', unchecked },
  };
  expect(uncheckedText(product)).toBe('家にある量 1 つ、消した家にある量 1 つ');
});
