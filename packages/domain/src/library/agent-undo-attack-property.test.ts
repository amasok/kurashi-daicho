// 細工した名前と値の前の内容を戻しても、落ちず、ほかを変えない。製品・会社・名前は架空のもの
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { keysOfGroups, undoGroups, undone, undoPlan } from './agent-undo.ts';
import type { Product } from './product.ts';
import { id, product, stock } from './test-support.ts';

const NAME = '架空の係';
const AT = 2_000_000_000_000;
const NOW = AT + 1000;
/** まとめて戻す */
const all = (from: Product) => {
  const plan = undoPlan(from, undoGroups(from), NOW);
  const keys = keysOfGroups(plan.groups);
  const back = keys.length === 0 ? from : undone(from, from, keys, NOW);
  if (typeof back === 'string') throw new Error(back);
  return { plan, back };
};

describe('細工された名前と値', () => {
  const NAMES = [
    ...['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'note'],
    ...['lot:__proto__', 'plan:__proto__', 'quote:__proto__', 'balance:constructor'],
    ...['asset', 'schedule', 'trade:toString', 'stockSplit:__proto__', 'dividend:valueOf'],
  ];
  const value = fc.oneof(
    fc.jsonValue({ maxDepth: 30 }),
    fc.constantFrom(
      JSON.parse('{"__proto__":{"polluted":1},"id":"__proto__"}') as object,
      'あ'.repeat(5000),
      Array.from({ length: 2000 }, () => 1),
    ),
  );
  const item = fc.record(
    { key: fc.constantFrom(...NAMES), value, basis: fc.string(), unit: fc.string() },
    { requiredKeys: ['key'] },
  );

  it('落ちず、プロトタイプを汚さず、確かめていない項目のほかを変えない', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...NAMES), { minLength: 1 }),
        fc.array(item, { maxLength: 12 }),
        (unchecked, items) => {
          const record = JSON.parse(
            JSON.stringify({
              ...{ ...stock, id: id(1), note: '人のメモ' },
              agent: {
                ...{ name: NAME, at: AT, action: 'edited', unchecked },
                before: { at: AT, items },
              },
            }),
          ) as Product;
          const { back } = all(record);
          expect(back.name).toBe(record.name);
          if (!unchecked.includes('note')) expect(back.note).toBe('人のメモ');
          expect(({} as { polluted?: number }).polluted).toBeUndefined();
        },
      ),
      { numRuns: 500 },
    );
  });

  it('前の内容のない名前を大量に並べても、戻すものは出ない', () => {
    const unchecked = Array.from({ length: 2500 }, (_, index) => `history:${index.toString(36)}`);
    const items = unchecked.map((key) => ({ key }));
    const record = {
      ...product,
      agent: { name: NAME, at: AT, action: 'edited', unchecked, before: { at: AT, items } },
    } as unknown as Product;
    const plan = undoPlan(record, undoGroups(record), NOW);
    expect(plan.groups.length).toBeLessThanOrEqual(60);
  });
});
