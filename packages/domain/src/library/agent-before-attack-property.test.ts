// 前の内容は、いつも「最後に人が確かめた内容」か「残っていない」。2 台のまとめは、順番を入れ替えても同じ
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { changesToCheck } from './agent-before.ts';
import { editedByAgent, markItemChecked, markSeen } from './agent-mark.ts';
import { mergeProducts } from './merge.ts';
import type { Product } from './product.ts';
import { product } from './test-support.ts';

const plain: Product = { ...product, documents: [], note: 'n0' };
const FIELDS = ['model', 'note', 'nickname'] as const;
type Field = (typeof FIELDS)[number];
const field = fc.constantFrom(...FIELDS);
const value = fc.constantFrom('a', 'b', 'c', 'd');
const op = fc.oneof(
  fc.record({ type: fc.constant('agent' as const), field, value }),
  fc.record({ type: fc.constant('oldWorker' as const), field, value }),
  fc.record({ type: fc.constant('human' as const), field, value }),
  fc.record({ type: fc.constant('item' as const), field }),
  fc.record({ type: fc.constant('all' as const) }),
  fc.record({ type: fc.constant('oldAll' as const) }),
);
type Op = typeof op extends fc.Arbitrary<infer T> ? T : never;

interface State {
  readonly record: Product;
  /** 項目ごとの、最後に人が確かめた値 */
  readonly confirmed: Readonly<Record<Field, string | undefined>>;
}
const start: State = {
  record: plain,
  confirmed: { model: plain.model, note: plain.note, nickname: plain.nickname },
};

function apply({ record, confirmed }: State, each: Op, at: number): State {
  const marked = record.agent?.unchecked ?? [];
  const seen = (keys: readonly Field[]) => ({
    ...confirmed,
    ...Object.fromEntries(keys.map((key) => [key, record[key]])),
  });
  switch (each.type) {
    case 'agent':
      return {
        confirmed,
        record: editedByAgent(record, { ...record, [each.field]: each.value }, '架空の係', at),
      };
    case 'oldWorker': {
      if (record[each.field] === each.value) return { record, confirmed };
      const agent = {
        ...record.agent,
        ...{ name: '架空の係', at, action: 'edited' as const },
        unchecked: [...new Set([...marked, each.field])],
      };
      return { confirmed, record: { ...record, [each.field]: each.value, editedAt: at, agent } };
    }
    case 'human': {
      const next = { ...record, [each.field]: each.value, editedAt: at };
      return {
        confirmed: { ...confirmed, [each.field]: each.value },
        record: markItemChecked(next, each.field),
      };
    }
    case 'item':
      return {
        confirmed: seen([each.field]),
        record: { ...markItemChecked(record, each.field), editedAt: at },
      };
    case 'all':
      return { confirmed: seen(FIELDS), record: { ...markSeen(record), editedAt: at } };
    case 'oldAll':
      return {
        confirmed: seen(FIELDS),
        record: record.agent
          ? { ...record, editedAt: at, agent: { ...record.agent, unchecked: [] } }
          : record,
      };
  }
}

const run = (from: State, ops: readonly Op[], at: number) =>
  ops.reduce((state, each, index) => apply(state, each, at + index), from);

/** 「前」として見せる値が、確かめた値と違う項目 */
const wrong = ({ record, confirmed }: State) =>
  changesToCheck(record).changes.filter(({ key, status, before, now }) => {
    const known = confirmed[key as Field];
    if (status === 'added') return known !== undefined;
    if (status === 'same') return now !== known;
    if (status === 'changed' || status === 'removed') return before !== known;
    return false;
  });

describe('前の内容', () => {
  it('1 台でどう重ねても、確かめていない値を「前」にしない', async () => {
    await fc.assert(
      fc.property(fc.array(op, { maxLength: 25 }), (ops) => {
        let state = start;
        for (const [index, each] of ops.entries()) {
          state = apply(state, each, 1000 + index);
          expect(wrong(state)).toEqual([]);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('2 台のまとめは、入れ替えても同じ項目の同じ前になる', async () => {
    await fc.assert(
      fc.property(
        fc.array(op, { maxLength: 6 }),
        fc.array(op, { maxLength: 6 }),
        fc.array(op, { maxLength: 6 }),
        (shared, left, right) => {
          const base = run(start, shared, 1000);
          const mine = run(base, left, 2000).record;
          const theirs = run(base, right, 3000).record;
          const sides = [
            mergeProducts({ base: base.record, mine, theirs }),
            mergeProducts({ base: base.record, mine: theirs, theirs: mine }),
          ];
          const [a, b] = sides.map((result) =>
            result.status === 'merged'
              ? Object.fromEntries(
                  changesToCheck(result.product).changes.map(({ key, status, before }) => [
                    key,
                    [status === 'same' ? 'same' : status, before],
                  ]),
                )
              : null,
          );
          if (a && b) expect(a).toEqual(b);
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('2 台のまとめの「前」は、どちらかの台で確かめた値か、元の確かめた値', async () => {
    await fc.assert(
      fc.property(
        fc.array(op, { maxLength: 6 }),
        fc.array(op, { maxLength: 6 }),
        fc.array(op, { maxLength: 6 }),
        (shared, left, right) => {
          const base = run(start, shared, 1000);
          const mine = run(base, left, 2000);
          const theirs = run(base, right, 3000);
          const result = mergeProducts({
            base: base.record,
            mine: mine.record,
            theirs: theirs.record,
          });
          if (result.status !== 'merged') return;
          for (const { key, status, before } of changesToCheck(result.product).changes) {
            if (status !== 'changed' && status !== 'removed') continue;
            const known = [base, mine, theirs].map(({ confirmed }) => confirmed[key as Field]);
            expect(known).toContain(before);
          }
        },
      ),
      { numRuns: 1000 },
    );
  });
});
