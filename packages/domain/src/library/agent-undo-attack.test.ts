// 前の内容に戻すのを、壊しにいく。製品・会社・名前は架空のもの
import { describe, expect, it } from 'vitest';
import { restoredSchedule } from '../reminder/index.ts';
import { editedByAgent, uncheckedItems } from './agent-mark.ts';
import { keysOfGroups, undoGroups, undone, undoPlan } from './agent-undo.ts';
import type { Product } from './product.ts';
import { fillRounds, withPlan } from './round-record.ts';
import { addStockSplit, writtenDueSplits } from './stock-split-record.ts';
import { careIdOf, date, everything, stock, without } from './test-support.ts';

const NAME = '架空の係';
const AT = 2_000_000_000_000;
const NOW = AT + 1000;
const ok = <T>(found: T | string): T => {
  if (typeof found === 'string') throw new Error(found);
  return found;
};
const write = (from: Product, after: Product, at = AT): Product =>
  editedByAgent(from, after, NAME, at);
/** まとめて戻す */
const all = (from: Product) => {
  const plan = undoPlan(from, undoGroups(from), NOW, restoredSchedule);
  const keys = keysOfGroups(plan.groups);
  return {
    plan,
    back: keys.length === 0 ? from : ok(undone(from, from, keys, NOW, restoredSchedule)),
  };
};
const bare = (from: Product) => without(from, 'agent', 'editedAt', 'format');

describe('分割の日と、積立の日が来る', () => {
  it('予定の分割をエージェントが足し、その日が来てから戻すと、配当の予定も元の額になる', () => {
    const from: Product = {
      ...stock,
      dividends: [{ id: careIdOf(11), amount: 50, month: 3, checkedAt: 1 }],
    };
    const planned = ok(
      addStockSplit(
        from,
        { on: date('2026-12-20'), from: 1, to: 2 },
        { today: date('2026-12-01'), now: AT, shown: from },
      ),
    );
    const due = writtenDueSplits(write(from, planned), planned, date('2026-12-28'));
    expect(due.dividends?.[0]?.amount).toBe(25);
    const { plan, back } = all(due);
    expect(plan.left).toEqual([]);
    expect(back.dividends).toEqual(from.dividends);
    expect(back.stockSplits).toBeUndefined();
  });

  it('エージェントが積立を決め、その買い増しが記録された後は、戻さない', () => {
    const from: Product = { ...stock, asset: { type: 'fund' } };
    const planned = ok(
      withPlan(
        from,
        careIdOf(1),
        { plan: { amount: 10_000, day: 10, from: '2026-12' }, settlesNextDay: false },
        AT,
      ),
    );
    const filled = fillRounds(
      write(from, planned),
      [{ on: date('2026-12-10'), price: 2500 }],
      date('2026-12-30'),
      NOW,
    );
    if ('problem' in filled) throw new Error(filled.problem);
    expect(filled.product.trades).toHaveLength(1);
    const { plan } = all(filled.product);
    expect(plan.groups).toEqual([]);
    expect(plan.left.map(({ problem }) => problem)).toEqual(['moved']);
  });
});

describe('ほかの種類の記録', () => {
  it('リマインダーの予定とメモは、前のものに戻る', () => {
    const todo: Product = {
      ...{ format: 1, kind: 'todo', name: '架空の水やり', note: '人のメモ' },
      ...{ warranties: [], documents: [], editedAt: 1 },
      schedule: { repeat: 'weekly', time: '07:15', weekdays: [1, 4], from: 1, again: 0, to: 'all' },
    } as unknown as Product;
    const edited = write(todo, {
      ...todo,
      note: '係のメモ',
      schedule: { repeat: 'daily', time: '21:00', from: 2, again: 3, to: 'all' },
    });
    // 過ぎた回を知らせないように、`from` だけは先に進む
    const { from } = all(edited).back.schedule ?? {};
    expect(bare(all(edited).back)).toEqual(
      bare({ ...todo, schedule: { ...todo.schedule, from } } as Product),
    );
  });

  it.each(['car', 'contract', 'person', 'supply', 'home'] as const)(
    '%s の記録は、戻せたものは前と同じになり、戻せないものはわけが出る',
    (kind) => {
      const from = { ...without(everything, 'disposedOn', 'disposal'), kind } as Product;
      const edited = write(from, {
        ...from,
        ...{ name: '別の名前', note: '係のメモ', links: [], payments: [], history: [] },
        ...{ deadlines: [], purchases: [], stocks: [], care: [], careLog: [] },
      });
      const { plan, back } = all(edited);
      expect(plan.groups.length).toBeGreaterThan(0);
      expect(uncheckedItems(back)).toEqual(expect.arrayContaining(keysOfGroups(plan.left)));
      expect(back.name).toBe(from.name);
      for (const key of keysOfGroups(plan.groups)) expect(uncheckedItems(back)).not.toContain(key);
    },
  );
});

describe('読めない前の内容', () => {
  it('違う型の前の内容は、いまの値を消さず、残せなかったと出す', () => {
    const from: Product = { ...stock, note: '人のメモ' };
    const edited = write(from, { ...from, note: '係のメモ' });
    const crafted = {
      ...edited,
      agent: { ...edited.agent, before: { at: AT, items: [{ key: 'note', value: { a: 1 } }] } },
    } as unknown as Product;
    const { plan, back } = all(crafted);
    expect(plan.left.map(({ problem }) => problem)).toEqual(['lost']);
    expect(back.note).toBe('係のメモ');
  });

  it('この版が知らない名前は、戻さず、確かめていないまま残す', () => {
    const key = 'someday:1';
    const record = {
      ...stock,
      agent: {
        ...{ name: NAME, at: AT, action: 'edited', unchecked: [key] },
        before: { at: AT, items: [{ key, value: 'x' }] },
      },
    } as unknown as Product;
    const { plan, back } = all(record);
    expect(plan.left.map(({ problem }) => problem)).toEqual(['unreadable']);
    expect(uncheckedItems(back)).toEqual([key]);
  });
});
