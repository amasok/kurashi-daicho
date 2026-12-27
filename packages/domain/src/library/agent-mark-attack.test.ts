// 人がオフラインで直した内容と、エージェントが直した内容の、すべての組み合わせを重ねる。製品は架空のもの
import { describe, expect, it } from 'vitest';
import { editedByAgent, markChecked, uncheckedItems } from './agent-mark.ts';
import { changedItems, itemValue } from './items.ts';
import { mergeProducts } from './merge.ts';
import type { Product } from './product.ts';
import { id, product, warranty, without } from './test-support.ts';

const NAME = '架空のお手伝いさん';
const link = { id: id(41), type: 'other', name: '控え', url: 'https://example.com/a' } as const;
const second = { ...warranty, id: id(12), months: 36 };

type Change = (from: Product) => Product;
const CHANGES: Readonly<Record<string, Change>> = {
  nothing: (from) => from,
  name: (from) => ({ ...from, name: `${from.name} 2` }),
  price: (from) => ({ ...from, price: 100 }),
  otherPrice: (from) => ({ ...from, price: 200 }),
  emptyMaker: (from) => without(from, 'maker'),
  editWarranty: (from) => ({
    ...from,
    warranties: from.warranties.map((found) =>
      found.id === warranty.id ? { ...warranty, months: 60 } : found,
    ),
  }),
  removeWarranty: (from) => ({
    ...from,
    warranties: from.warranties.filter((found) => found.id !== second.id),
  }),
  addWarranty: (from) => ({
    ...from,
    warranties: [...from.warranties, { ...warranty, id: id(13), months: 1 }],
  }),
  editLink: (from) => ({
    ...from,
    links: (from.links ?? []).map((found) => ({ ...found, name: '新しい控え' })),
  }),
  removeLink: (from) => without(from, 'links'),
};

const plain: Product = {
  ...product,
  documents: [],
  warranties: [warranty, second],
  links: [link],
};
/** 前に直して、まだ確かめていないものがある */
const marked = editedByAgent({ ...plain, note: '前の' }, plain, NAME, 1000);

describe.each([
  ['印のない製品', plain],
  ['前の印が残っている製品', marked],
])('%s に、人とエージェントの直しを重ねる', (_label, base) => {
  const cases = Object.keys(CHANGES).flatMap((human) =>
    Object.keys(CHANGES).map((agent) => [human, agent] as const),
  );

  it.each(cases)('人は %s、エージェントは %s', (human, agent) => {
    // 人が画面で保存すると、前の印はすべて外れる
    const edited = (CHANGES[human] as Change)(base);
    const mine = human === 'nothing' ? base : { ...markChecked(edited), editedAt: 3000 };
    const after = (CHANGES[agent] as Change)(base);
    const theirs = agent === 'nothing' ? base : editedByAgent(base, after, NAME, 5000);
    const byHuman = changedItems(base, mine);
    const byAgent = changedItems(base, theirs);
    const clashes = byHuman.filter((key) => {
      const [a, b] = [itemValue(mine, key).value, itemValue(theirs, key).value];
      // 片方が外した保証とリンクは、直したほうが残る
      const isRemoval = key.includes(':') && (a === undefined || b === undefined);
      return byAgent.includes(key) && !isRemoval && JSON.stringify(a) !== JSON.stringify(b);
    });

    const result = mergeProducts({ base, mine, theirs });
    if (clashes.length > 0) {
      expect(result.status).toBe('conflicted');
      if (result.status !== 'conflicted') return;
      expect(result.conflicts.map(({ key }) => key).sort()).toEqual(clashes.sort());
      // どちらを選んでも、印は外れる
      for (const side of ['mine', 'theirs'] as const) {
        const choices = Object.fromEntries(clashes.map((key) => [key, side]));
        const chosen = mergeProducts({ base, mine, theirs }, choices);
        expect(chosen.status).toBe('merged');
        if (chosen.status !== 'merged') continue;
        for (const key of clashes) expect(uncheckedItems(chosen.product)).not.toContain(key);
      }
      return;
    }
    expect(result.status).toBe('merged');
    if (result.status !== 'merged') return;
    const merged = result.product;
    // 人が直したものは消えない
    for (const key of byHuman) {
      if (byAgent.includes(key) && itemValue(mine, key).value === undefined) continue;
      expect([key, itemValue(merged, key).value]).toEqual([key, itemValue(mine, key).value]);
    }
    // エージェントだけが直して残ったものには、印がある
    for (const key of byAgent) {
      if (byHuman.includes(key)) continue;
      expect([key, itemValue(merged, key).value]).toEqual([key, itemValue(theirs, key).value]);
      expect(uncheckedItems(merged)).toContain(key);
    }
  });
});
