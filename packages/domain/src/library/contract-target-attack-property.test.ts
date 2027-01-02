// 契約の対象を 2 台で付け外しする・エージェントが直して戻すところを、性質で確かめる。値は架空のもの
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { editedByAgent, uncheckedItems } from './agent-mark.ts';
import { undone } from './agent-undo.ts';
import { changeTargets, targetIdsOf } from './contract-target.ts';
import { mergeProducts } from './merge.ts';
import { MAX_TARGETS, parseProduct, type Product } from './product.ts';
import { id } from './test-support.ts';

const CONTRACT: Product = {
  ...{ format: 1, kind: 'contract', name: '遠隔操作アプリ' },
  ...{ warranties: [], documents: [], editedAt: 1 },
};
const targetId = fc.nat({ max: 23 }).map((each) => id(each + 1));
const target = targetId.map((each) => ({ id: each }));
const base = fc.uniqueArray(targetId, { maxLength: MAX_TARGETS }).map((ids): Product => ({
  ...CONTRACT,
  ...(ids.length > 0 && { targets: ids.map((each) => ({ id: each })) }),
}));
const operations = fc.array(
  fc.record({
    add: fc.array(target, { maxLength: 4 }),
    remove: fc.array(targetId, { maxLength: 4 }),
  }),
  { maxLength: 6 },
);
type Operations = typeof operations extends fc.Arbitrary<infer Value> ? Value : never;

/** 断られた操作は飛ばす */
const operated = (product: Product, by: Operations, now: number): Product =>
  by.reduce((each, change) => {
    const changed = changeTargets(each, change, now);
    return typeof changed === 'string' ? each : changed;
  }, product);
const sorted = (product: Product) => targetIdsOf(product).toSorted();
const merged = (versions: Parameters<typeof mergeProducts>[0]): Product => {
  const result = mergeProducts(versions);
  if (result.status !== 'merged') return expect.fail(result.status);
  return result.product;
};

it('まとめると、どちらかが足したものは残り、どちらかが外したものは外れる', async () => {
  await fc.assert(
    fc.property(base, operations, operations, (start, first, second) => {
      const mine = operated(start, first, 2);
      const theirs = operated(start, second, 3);
      const result = merged({ base: start, mine, theirs });
      const [old, a, b] = [start, mine, theirs].map((each) => new Set(targetIdsOf(each)));
      if (!old || !a || !b) return expect.fail('対象がない');
      const expected = [...new Set([...old, ...a, ...b])].filter(
        (each) => (a.has(each) && b.has(each)) || !old.has(each),
      );
      expect(sorted(result)).toEqual(expected.toSorted());
      expect(sorted(merged({ base: start, mine: theirs, theirs: mine }))).toEqual(sorted(result));
      expect(parseProduct(JSON.stringify(result))).toEqual({
        status: 'editable',
        product: result,
      });
      // もう一度まとめても変わらない
      expect(sorted(merged({ base: theirs, mine: result, theirs }))).toEqual(sorted(result));
    }),
  );
});

it('上限を超えた契約は、増やせず、減らせる', async () => {
  await fc.assert(
    fc.property(
      fc.uniqueArray(targetId, { minLength: MAX_TARGETS + 1, maxLength: 20 }),
      targetId,
      fc.nat({ max: 19 }),
      (ids, added, at) => {
        const over: Product = { ...CONTRACT, targets: ids.map((each) => ({ id: each })) };
        const grown = changeTargets(over, { add: [{ id: added }] }, 2);
        expect(grown).toBe(ids.includes(added) ? over : 'too-many-targets');
        const remove = [ids[at % ids.length] ?? ''];
        const less = changeTargets(over, { remove }, 2);
        if (typeof less === 'string') return expect.fail(less);
        expect(targetIdsOf(less)).toEqual(ids.filter((each) => !remove.includes(each)));
      },
    ),
  );
});

it('エージェントの付け外しをまとめて戻すと、前の対象になる', async () => {
  await fc.assert(
    fc.property(base, operations, (before, by) => {
      const after = editedByAgent(before, operated(before, by, 2), '架空の係', 3);
      const keys = uncheckedItems(after);
      if (keys.length === 0) return;
      const back = undone(after, after, keys, 4);
      if (typeof back === 'string') return expect.fail(back);
      expect(sorted(back)).toEqual(sorted(before));
      expect(uncheckedItems(back)).toEqual([]);
    }),
  );
});

it('いっぱいの契約で入れ替えたものは、まとめて戻せる。外したものだけを戻して超えることはしない', () => {
  const ids = Array.from({ length: MAX_TARGETS }, (_, index) => id(index + 1));
  const full: Product = { ...CONTRACT, targets: ids.map((each) => ({ id: each })) };
  const [removed, added] = [id(1), id(50)];
  const after = editedByAgent(
    full,
    operated(full, [{ add: [{ id: added }], remove: [removed] }], 2),
    ...(['架空の係', 3] as const),
  );
  const back = undone(after, after, uncheckedItems(after), 4);
  if (typeof back === 'string') return expect.fail(back);
  expect(sorted(back)).toEqual(ids);
  expect(undone(after, after, [`target:${removed}`], 4)).toBe('invalid');
});
