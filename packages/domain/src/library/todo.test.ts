// 種類「リマインダー」の記録の形 (docs/stage-8.md)。1 つ前の形との行き来は before-care と同じ仕組み
import { describe, expect, it } from 'vitest';
import { parseProduct as parsePrevious } from './before-care.fixture.ts';
import { deadlinesOf, mergeProducts, parseProduct, type Product, type Schedule } from './index.ts';

const schedule: Schedule = { repeat: 'daily', time: '07:15', from: 1, again: 1, to: 'all' };
const todo: Product = {
  ...{ format: 1, kind: 'todo', name: '植木に水をやる', warranties: [], documents: [] },
  ...{ editedAt: 0, schedule },
};
const parse = (product: object) => parseProduct(JSON.stringify(product));

describe('読む', () => {
  it('知らない繰り返しと、知らない項目も残して読む', () => {
    const newer = { ...todo, schedule: { ...schedule, repeat: 'yearly', later: 1 } };
    expect(parse(newer)).toEqual({ status: 'editable', product: newer });
  });

  it.each([{ time: 7 }, { to: [1] }, { from: '1' }, { weekdays: 'x' }, { date: 'x' }])(
    '%j は、読めない',
    (fields) => {
      expect(parse({ ...todo, schedule: { ...schedule, ...fields } }).status).not.toBe('editable');
    },
  );

  it('期限の並びに出さない', () => {
    const deadline = { id: 'a', name: '架空', action: 'end', dueOn: '2027-01-01' };
    expect(deadlinesOf({ ...todo, deadlines: [deadline] } as unknown as Product)).toEqual([]);
  });
});

describe('重なった変更', () => {
  const edited = (fields: Partial<Product>) => ({ ...todo, ...fields });
  const later = { ...schedule, time: '08:00' };

  it('文と時刻なら、両方が残る', () => {
    const merged = mergeProducts({
      base: todo,
      mine: edited({ name: '水やり' }),
      theirs: edited({ schedule: later }),
    });
    expect(merged).toMatchObject({
      status: 'merged',
      product: { name: '水やり', schedule: later },
    });
  });

  it('時刻どうしなら、人に選んでもらう', () => {
    const mine = { ...schedule, time: '09:00' };
    const merged = mergeProducts({
      base: todo,
      mine: edited({ schedule: mine }),
      theirs: edited({ schedule: later }),
    });
    expect(merged).toMatchObject({
      conflicts: [{ item: 'schedule', mine, theirs: later }],
    });
  });

  it('1 つ前の画面で直しても、時刻が残る', () => {
    const read = parsePrevious(JSON.stringify(todo));
    if (read.status !== 'editable') throw new Error('1 つ前の画面で読めない');
    expect(parse({ ...read.product, name: '水やり' })).toEqual({
      status: 'editable',
      product: { ...todo, name: '水やり' },
    });
  });
});
