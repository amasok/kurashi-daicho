// 人の対象の種類 (`kind: 'person'`) が、まとめても戻しても外れないこと。外れると、人を見せていないエージェントに
// 隠せなくなる (docs/contract-targets.md の「人を見せていないエージェント」)。値は架空のもの
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { editedByAgent, uncheckedItems } from './agent-mark.ts';
import { undone } from './agent-undo.ts';
import { changeTargets, targetOf } from './contract-target.ts';
import { mergeProducts } from './merge.ts';
import { MAX_TARGETS, parseProduct, type Product } from './product.ts';
import { id } from './test-support.ts';

const CONTRACT: Product = {
  ...{ format: 1, kind: 'contract', name: '架空の保険' },
  ...{ warranties: [], documents: [], editedAt: 1 },
};
/** 偶数は人。同じ ID は、いつも同じ種類 */
const targetAt = (each: number) => targetOf(id(each), { kind: each % 2 === 0 ? 'person' : 'car' });
const number = fc.integer({ min: 1, max: 16 });
const base = fc.uniqueArray(number, { maxLength: MAX_TARGETS }).map((all): Product => ({
  ...CONTRACT,
  ...(all.length > 0 && { targets: all.map(targetAt) }),
}));
const operations = fc.array(
  fc.record({
    add: fc.array(number.map(targetAt), { maxLength: 4 }),
    remove: fc.array(number.map(id), { maxLength: 4 }),
  }),
  { maxLength: 6 },
);
type Operations = typeof operations extends fc.Arbitrary<infer Value> ? Value : never;

const operated = (product: Product, by: Operations): Product =>
  by.reduce((each, change) => {
    const changed = changeTargets(each, change, 2);
    return typeof changed === 'string' ? each : changed;
  }, product);

const expectKinds = (product: Product) => {
  for (const each of product.targets ?? []) {
    expect(each).toEqual(targetAt(Number(each.id.slice(-2))));
  }
};

it('2 台の分をまとめても、読み直しても、人の種類は残る', async () => {
  await fc.assert(
    fc.property(base, operations, operations, (start, first, second) => {
      const [mine, theirs] = [operated(start, first), operated(start, second)];
      const result = mergeProducts({ base: start, mine, theirs });
      if (result.status !== 'merged') return expect.fail(result.status);
      expectKinds(result.product);
      const parsed = parseProduct(JSON.stringify(result.product));
      if (parsed.status !== 'editable') return expect.fail(parsed.status);
      expectKinds(parsed.product);
    }),
  );
});

it('外した人を元に戻すと、種類も戻る', async () => {
  await fc.assert(
    fc.property(base, operations, (start, by) => {
      const after = editedByAgent(start, operated(start, by), '架空の係', 3);
      const keys = uncheckedItems(after);
      if (keys.length === 0) return;
      const back = undone(after, after, keys, 4);
      if (typeof back === 'string') return expect.fail(back);
      expectKinds(back);
    }),
  );
});
