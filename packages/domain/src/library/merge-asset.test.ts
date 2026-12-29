// 資産のまとめ方と、公開済みの版との行き来 (docs/assets.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addedByAgent, uncheckedItems } from './agent-mark.ts';
import {
  addLot,
  removeLot,
  replaceLot,
  setQuote,
  splitLot,
  undoSplit,
  withAsset,
} from './asset-record.ts';
import { parseProduct as parsePrevious } from './before-place.fixture.ts';
import { mergeProducts, type Side } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import { careIdOf, date, gold, stock } from './test-support.ts';

function merge(mine: Partial<Product>, theirs: Partial<Product>, base: Product | null = stock) {
  const from = base ?? stock;
  return mergeProducts({ base, mine: { ...from, ...mine }, theirs: { ...from, ...theirs } });
}
function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
}

describe('公開済みの版 (v0.1.0)', () => {
  const later = {
    ...gold,
    asset: { ...gold.asset, later: { deep: [1] } },
    lots: [{ ...gold.lots?.[0], quantity: -1, wrapper: 'x', later: 1 }],
    quotes: [{ on: '2030-01-01', price: 1e300, checkedAt: 1, later: 1 }],
  };

  it.each([stock, gold, later])('名前を直しても、どの項目も消えない', (from) => {
    const read = parsePrevious(JSON.stringify(from));
    if (read.status !== 'editable') throw new Error(read.status);
    const edited = { ...read.product, name: '新しい名前', note: '足した', editedAt: 2000 };
    expect(parseProduct(JSON.stringify(edited))).toEqual({
      status: 'editable',
      product: { ...from, name: '新しい名前', note: '足した', editedAt: 2000 },
    });
  });
});

it('日付・ID・型の違うものは、読まない', () => {
  for (const wrong of [
    { quotes: [...(stock.quotes ?? []), ...(stock.quotes ?? [])] },
    { quotes: [{ on: '2026-02-30', price: 1, checkedAt: 1 }] },
    { lots: [{ id: careIdOf(1), quantity: '1' }] },
    { lots: [{ id: careIdOf(1), quantity: 1, split: { on: '2026-01-01' } }] },
    { asset: { code: '0000' } },
    { asset: { type: 'gold', profile: { text: '' } } },
  ]) {
    expect(parseProduct(JSON.stringify({ ...stock, ...wrong })).status).toBe('invalid');
  }
});

describe('2 台の重なり', () => {
  it('別々に足した持ち分は、両方残る', () => {
    const mine = done(addLot(stock, { id: careIdOf(8), quantity: 1 }, 2000));
    const theirs = done(addLot(stock, { id: careIdOf(9), quantity: 2 }, 3000));
    const merged = merge(mine, theirs);
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(merged.product.lots?.map(({ id }) => id)).toEqual(
      [1, 2, 9, 8].map((number) => careIdOf(number)),
    );
  });

  it('同じ持ち分か、銘柄のことを別々に直したら、選んでもらう', () => {
    const lots = (quantity: number) => (stock.lots ?? []).map((lot) => ({ ...lot, quantity }));
    const conflicts = merge({ lots: lots(1) }, { lots: lots(2) });
    expect(conflicts).toMatchObject({
      status: 'conflicted',
      conflicts: [{ key: `lot:${careIdOf(1)}` }, { key: `lot:${careIdOf(2)}` }],
    });
    const asset = (sector: string) => ({ asset: { type: 'stock-jp', sector } });
    expect(merge(asset('あ'), asset('い'))).toMatchObject({ conflicts: [{ key: 'asset' }] });
  });

  it('片方が全部を精錬分割し、もう片方が元を直していたら、両方を残さずに選んでもらう', () => {
    const mine = done(
      splitLot(
        gold,
        {
          ...{ id: careIdOf(1), on: date('2024-09-03') },
          ...{ count: 3, weight: 100, into: 30 },
        },
        2000,
      ),
    );
    const theirs = { lots: (gold.lots ?? []).map((lot) => ({ ...lot, account: '自宅' })) };
    const key = `lot:${careIdOf(1)}`;
    expect(merge(mine, theirs, gold)).toMatchObject({ status: 'conflicted', conflicts: [{ key }] });
    const chosen = mergeProducts(
      { base: gold, mine, theirs: { ...gold, ...theirs } },
      { [key]: 'mine' satisfies Side },
    );
    expect(chosen).toMatchObject({ status: 'merged', product: { lots: mine.lots } });
  });

  it('2 台で同じ一部の分割を入れても、金は増えない。中身か本数が違えば、選んでもらう', () => {
    const plan = { id: careIdOf(1), on: date('2024-09-03'), count: 1, weight: 100, into: 10 };
    const mine = done(splitLot(gold, plan, 2000));
    const received = `lot:${mine.lots?.[1]?.id ?? ''}`;
    const having = (part: object) => done(splitLot(gold, { ...plan, ...part }, 3000));
    expect(merge(mine, having({}), gold)).toMatchObject({ product: { lots: mine.lots } });
    expect(merge(mine, having({ fee: 100 }), gold)).toMatchObject({
      conflicts: [{ key: received }],
    });
    expect(merge(mine, having({ count: 2, into: 20 }), gold)).toMatchObject({
      conflicts: [{ key: `lot:${careIdOf(1)}` }, { key: received }],
    });
  });

  it('分割の取り消しと、分割した分の直しが重なったら、選んでもらう。ただ消したのなら、直したほうを残す', () => {
    const plan = { id: careIdOf(1), on: date('2024-09-03'), count: 1, weight: 100, into: 10 };
    const base = done(splitLot(gold, plan, 2000));
    const [rest, bar] = base.lots ?? [];
    if (!rest || !bar) throw new Error('持ち分がない');
    const undone = done(undoSplit(base, bar.id, 3000));
    const changed = done(replaceLot(base, { ...bar, account: '自宅' }, 3000));
    const key = `lot:${bar.id}`;
    expect(merge(undone, changed, base)).toMatchObject({ conflicts: [{ key }] });
    expect(merge(changed, undone, base)).toMatchObject({ conflicts: [{ key }] });
    expect(
      mergeProducts({ base, mine: undone, theirs: changed }, { [key]: 'mine' satisfies Side }),
    ).toMatchObject({ product: { lots: gold.lots } });
    expect(merge(removeLot(base, bar.id, 3000), changed, base)).toMatchObject({
      product: { lots: changed.lots },
    });
  });

  it('種類を替えたのと、別の単位の持ち分を足したのが重なったら、種類を選んでもらう', () => {
    const base: Product = { ...stock, lots: [], quotes: [] };
    const added = done(addLot(base, { id: careIdOf(8), quantity: 100 }, 2000));
    for (const type of ['gold', 'fund']) {
      const changed = done(withAsset(base, { type }, 2000));
      expect(merge(changed, added, base)).toMatchObject({ conflicts: [{ key: 'asset' }] });
      expect(merge(added, changed, base)).toMatchObject({ conflicts: [{ key: 'asset' }] });
    }
    // 株どうしなら、数の意味は同じ
    const foreign = done(withAsset(base, { type: 'stock-foreign' }, 2000));
    expect(merge(foreign, added, base)).toMatchObject({ status: 'merged' });
  });

  it('値段は、日付ごとにまとめ、同じ日なら後で確かめたほうを取る。どちら側から見ても同じ', () => {
    const on = date('2026-12-28');
    const older = done(setQuote(stock, { on, price: 2700, checkedAt: 50 }, 2000));
    const newer = done(setQuote(stock, { on, price: 2600, checkedAt: 60 }, 2000));
    const other = done(
      setQuote(older, { on: date('2026-12-27'), price: 2660, checkedAt: 40 }, 2000),
    );
    const expected = [
      stock.quotes?.[0],
      { on: '2026-12-27', price: 2660, checkedAt: 40 },
      { on, price: 2600, checkedAt: 60 },
    ];
    for (const base of [stock, null]) {
      expect(merge(other, newer, base)).toMatchObject({ product: { quotes: expected } });
      expect(merge(newer, other, base)).toMatchObject({ product: { quotes: expected } });
    }
  });

  it('片方が値段を消しただけなら、消える', () => {
    const merged = merge({ quotes: [] }, { name: '相手' });
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(merged.product).not.toHaveProperty('quotes');
  });

  it('見えない違いがあれば、選ばせずに更新を促す', () => {
    const asset = (part: object) => ({ asset: { type: 'stock-jp', ...part } });
    const lot = (part: object) => ({ lots: [{ id: careIdOf(1), quantity: 1, ...part }] });
    const split = (later: number) => ({
      split: { on: date('2026-01-01'), weight: 1, quantity: 1, later },
    });
    const profile = (later: number) => ({ profile: { text: 'あ', on: date('2026-01-01'), later } });
    for (const [mine, theirs] of [
      [asset({ type: 'a' }), asset({ type: 'b' })],
      [asset(profile(1)), asset(profile(2))],
      [lot({ wrapper: 'a' }), lot({ wrapper: 'b' })],
      [lot(split(1)), lot(split(2))],
    ] as const) {
      expect(merge(mine, theirs)).toEqual({ status: 'update-required' });
    }
  });
});

it('エージェントが足すと、銘柄のこと・持ち分・値段に、確かめていない印が付く', () => {
  const marked = addedByAgent(stock, '架空', 5);
  expect(uncheckedItems(marked)).toEqual([
    ...['name', 'asset', `lot:${careIdOf(1)}`, `lot:${careIdOf(2)}`],
    ...['quote:2026-11-28', 'quote:2026-12-28'],
  ]);
  // 人が直すと、確かめたことになる。相手の画面で印が残っていても、戻らない
  const quote = { on: date('2026-12-28'), price: 2700, checkedAt: 9 };
  const changed = done(setQuote(marked, quote, 6));
  const merged = merge(changed, { ...marked, note: '相手' }, marked);
  if (merged.status !== 'merged') throw new Error(merged.status);
  expect(uncheckedItems(merged.product)).toEqual([
    ...['name', 'asset', `lot:${careIdOf(1)}`, `lot:${careIdOf(2)}`, 'quote:2026-11-28'],
  ]);
});
