// 2 台で別々に操作した記録をまとめる決まりを、性質で確かめる。操作は画面とエージェントと同じ関数を通す
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { mergeProducts, type ProductVersions, type Side } from './merge.ts';
import { operatedVersions } from './operations-property-support.ts';
import { parseProduct, type Product } from './product.ts';

const OTHER = { mine: 'theirs', theirs: 'mine' } as const satisfies Record<Side, Side>;

/** 項目の順と並びの順を除いた中身。並びは、相手のものの後に自分のものを続けるので、端末ごとに違う */
function contentOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((each) => JSON.stringify(contentOf(each))).sort();
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([name, each]) => name !== 'editedAt' && !(Array.isArray(each) && each.length === 0))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, each]) => [name, contentOf(each)]),
  );
}

const choicesOf = (versions: ProductVersions, sides: readonly Side[]): Record<string, Side> => {
  const result = mergeProducts(versions);
  return result.status === 'conflicted'
    ? Object.fromEntries(
        result.conflicts.map(({ key }, index) => [key, sides[index % sides.length] ?? 'mine']),
      )
    : {};
};

function merged(versions: ProductVersions, choices: Record<string, Side> = {}): Product {
  const result = mergeProducts(versions, choices);
  if (result.status !== 'merged') return expect.fail(result.status);
  return result.product;
}

const sides = fc.array(fc.constantFrom<Side>('mine', 'theirs'), { minLength: 1, maxLength: 4 });

/**
 * 両方が、同じ分割かもしれないものを違う日付で入れたか。相手の日付にそろえる決まりなので、まとめる端末で日付が違う
 * (docs/assets.md の「株式分割・併合」の「重なり」)
 */
const hasTwoSplitDays = ({ base, mine, theirs }: ProductVersions): boolean => {
  const idsOf = (product: Product | null) => product?.stockSplits?.map(({ id }) => id) ?? [];
  const isNew = (side: Product, other: Product) =>
    idsOf(side).some((id) => !idsOf(other).includes(id) && !idsOf(base).includes(id));
  return isNew(mine, theirs) && isNew(theirs, mine);
};

it('どちらの端末でまとめても、同じ中身になる', async () => {
  await fc.assert(
    fc.property(operatedVersions, sides, ({ base, mine, theirs }, chosen) => {
      fc.pre(!hasTwoSplitDays({ base, mine, theirs }));
      const choices = choicesOf({ base, mine, theirs }, chosen);
      const reversed = Object.fromEntries(
        Object.entries(choices).map(([key, side]) => [key, OTHER[side]]),
      );
      const result = merged({ base, mine, theirs }, choices);
      expect(contentOf(merged({ base, mine: theirs, theirs: mine }, reversed))).toEqual(
        contentOf(result),
      );
      expect(parseProduct(JSON.stringify(result)).status).toBe('editable');
    }),
  );
});

it('まとめたものを、もう 1 度まとめても変わらない', async () => {
  await fc.assert(
    fc.property(operatedVersions, sides, (versions, chosen) => {
      const { theirs } = versions;
      const result = merged(versions, choicesOf(versions, chosen));
      expect(contentOf(merged({ base: theirs, mine: result, theirs }))).toEqual(contentOf(result));
    }),
  );
});

it('片方だけが操作したか、両方が同じ操作をしたなら、人に聞かずにそのまま残す', async () => {
  await fc.assert(
    fc.property(operatedVersions, ({ base, mine }) => {
      for (const versions of [
        { base, mine, theirs: base },
        { base, mine: base, theirs: mine },
        { base, mine, theirs: mine },
      ]) {
        expect(contentOf(merged(versions))).toEqual(contentOf(mine));
      }
    }),
  );
});
