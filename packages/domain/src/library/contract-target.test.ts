// 契約の対象 (docs/contract-targets.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addedByAgent, editedByAgent, uncheckedItems } from './agent-mark.ts';
import { undone } from './agent-undo.ts';
import {
  canBeTarget,
  changeTargets,
  isContractOf,
  nameWithTarget,
  targetIdsOf,
} from './contract-target.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct as parsePrevious } from './previous-product.fixture.ts';
import { MAX_TARGETS, parseProduct, type Product } from './product.ts';
import { id } from './test-support.ts';

const CONTRACT: Product = {
  ...{ format: 1, kind: 'contract', name: '遠隔操作アプリ' },
  ...{ warranties: [], documents: [], editedAt: 1 },
};
const linked = (...ids: number[]): Product => ({
  ...CONTRACT,
  targets: ids.map((each) => ({ id: id(each) })),
});
const ids = (product: Product) => targetIdsOf(product);
const range = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => from + index);
const change = (product: Product, by: Parameters<typeof changeTargets>[1]): Product => {
  const changed = changeTargets(product, by, 9);
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
};
const merged = (base: Product | null, mine: Product, theirs: Product): Product => {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(result.status);
  return result.product;
};

it('対象になれるのは、製品・車・家だけ。種類がなければ製品', () => {
  expect(canBeTarget({})).toBe(true);
  const kinds = ['product', 'car', 'home', 'contract', 'supply', 'asset', 'person', 'todo'];
  expect(kinds.filter((kind) => canBeTarget({ kind }))).toEqual(['product', 'car', 'home']);
});

it('契約のほかに付いた対象は、ないものとして読む', () => {
  expect(isContractOf(linked(1), id(1))).toBe(true);
  expect(isContractOf(linked(1), id(2))).toBe(false);
  expect(isContractOf({ ...linked(1), kind: 'car' }, id(1))).toBe(false);
});

describe('付け外し', () => {
  it('もうあるものは足さず、ないものは外さない。何も変わらなければ、そのまま返す', () => {
    const product = linked(1, 2);
    expect(change(product, { add: [id(2)], remove: [id(3)] })).toBe(product);
    const changed = change(product, { add: [id(3), id(3)], remove: [id(1)] });
    expect(ids(changed)).toEqual([id(2), id(3)]);
    expect(changed.editedAt).toBe(9);
  });

  it('1 つもなくなれば、項目ごと外す', () => {
    expect(change(linked(1), { remove: [id(1)] })).toEqual({ ...CONTRACT, editedAt: 9 });
  });

  it('契約のほかには付けられない', () => {
    expect(changeTargets({ ...CONTRACT, kind: 'car' }, { add: [id(1)] }, 9)).toBe('not-contract');
  });

  it('上限まで付けられる。2 台の分をまとめて超えても、読めて、減らせる', () => {
    const full = linked(...range(1, MAX_TARGETS - 1));
    expect(ids(change(full, { add: [id(50)] }))).toHaveLength(MAX_TARGETS);
    expect(changeTargets(full, { add: [id(50), id(51)] }, 9)).toBe('too-many-targets');

    const over = merged(full, change(full, { add: [id(60)] }), change(full, { add: [id(70)] }));
    expect(ids(over)).toHaveLength(MAX_TARGETS + 1);
    expect(parseProduct(JSON.stringify(over)).status).toBe('editable');
    expect(ids(change(over, { remove: [id(1)] }))).toHaveLength(MAX_TARGETS);
    expect(changeTargets(over, { add: [id(80)] }, 9)).toBe('too-many-targets');
  });
});

describe('まとめる', () => {
  it('2 台で別々に足せば両方残り、片方だけが外したものは外れる', () => {
    const base = linked(1, 2);
    const mine = change(base, { add: [id(3)], remove: [id(1)] });
    const theirs = change(base, { add: [id(4)] });
    expect(ids(merged(base, mine, theirs)).toSorted()).toEqual([id(2), id(3), id(4)]);
  });

  it('2 台が同じものを足しても、1 つになる', () => {
    const [mine, theirs] = [linked(1), linked(1)];
    expect(ids(merged(CONTRACT, mine, theirs))).toEqual([id(1)]);
  });
});

it('前の版の画面は、対象のある契約を読め、直しても消さない', () => {
  const read = parsePrevious(JSON.stringify(linked(1, 2)));
  if (read.status !== 'editable') throw new Error(read.status);
  const saved = parseProduct(JSON.stringify({ ...read.product, name: '直した', editedAt: 5 }));
  expect(saved).toEqual({
    status: 'editable',
    product: { ...linked(1, 2), name: '直した', editedAt: 5 },
  });
  // 前の版が読むときと同じに、対象のない記録も読める
  expect(parseProduct(JSON.stringify(CONTRACT)).status).toBe('editable');
});

it.each([[{ id: 'x' }], [{}], ['x'], [{ id: id(1) }, { id: id(1) }]])(
  '形の違う並びは読まない: %j',
  (...targets) => {
    expect(parseProduct(JSON.stringify({ ...CONTRACT, targets })).status).toBe('invalid');
  },
);

describe('エージェントの印', () => {
  const key = (each: number) => `target:${id(each)}`;

  it('足したものと外したものに印が付き、人が外せば消える', () => {
    const before = linked(1);
    const after = editedByAgent(
      before,
      change(before, { add: [id(2)], remove: [id(1)] }),
      ...(['架空', 5] as const),
    );
    expect(uncheckedItems(after).toSorted()).toEqual([key(1), key(2)]);
    expect(uncheckedItems(change(after, { remove: [id(2)] }))).toEqual([key(1)]);
    expect(uncheckedItems(addedByAgent(before, '架空', 5))).toContain(key(1));
  });

  it('足したものは外し、外したものは付け直して、戻せる', () => {
    const before = linked(1, 2);
    const after = editedByAgent(
      before,
      change(before, { add: [id(3)], remove: [id(1)] }),
      ...(['架空', 5] as const),
    );
    const back = undone(after, after, [key(1), key(3)], 9);
    if (typeof back === 'string') throw new Error(back);
    expect(ids(back)).toEqual([id(2), id(1)]);
    expect(uncheckedItems(back)).toEqual([]);
  });
});

it('契約の名前に、対象を添える。呼び名があれば呼び名', () => {
  const car = { name: 'ファミリーカー' };
  expect(nameWithTarget('遠隔操作アプリ', undefined)).toBe('遠隔操作アプリ');
  expect(nameWithTarget('遠隔操作アプリ', car)).toBe('遠隔操作アプリ（ファミリーカー）');
  expect(nameWithTarget('保険', { ...car, nickname: '白い車' }, 1)).toBe(
    '保険（白い車 ほか 1 件）',
  );
});
