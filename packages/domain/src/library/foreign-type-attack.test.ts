// 「海外株・ETF」の選び直しと、もう片方の端末の直しが重なる組み合わせ (docs/assets.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { editedByAgent, uncheckedItems } from './agent-mark.ts';
import { addLot, setQuote, sortForeign, withAsset, withProfile } from './asset-record.ts';
import type { ForeignType } from './currency.ts';
import { mergeProducts, type Side } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import { date, stock } from './test-support.ts';

const base: Product = {
  ...stock,
  asset: { type: 'stock-foreign', code: 'ZZZZ', sector: '架空' },
  lots: [{ id: '000000000001', quantity: 10, cost: 100 }],
  quotes: [{ on: date('2026-12-01'), price: 120, checkedAt: 1 }],
};
const done = (changed: Product | string): Product => {
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
};
const sort = (type: ForeignType, from: Product = base) => done(sortForeign(from, type, 100));

type Edit = (from: Product) => Product;
const edits: Record<string, Edit> = {
  何もしない: (from) => from,
  メモ: (from) => ({ ...from, note: '架空のメモ', editedAt: 200 }),
  会社のこと: (from) => done(withProfile(from, { text: '架空の文', on: date('2026-12-20') }, 200)),
  コード: (from) =>
    done(withAsset(from, { ...from.asset, type: 'stock-foreign', code: 'YYYY' }, 200)),
  持ち分を足す: (from) => done(addLot(from, { id: '000000000002', quantity: 5 }, 200)),
  値段: (from) => done(setQuote(from, { on: date('2026-12-02'), price: 130, checkedAt: 2 }, 200)),
  優待: (from) => ({
    ...from,
    benefits: [
      {
        ...{ id: 'b00000000001', name: '架空の券', kind: 'amount', months: [3] },
        steps: [{ quantity: 1 }],
      },
    ],
    editedAt: 200,
  }),
};
const agentEdits = Object.fromEntries(
  Object.entries(edits).map(([name, edit]) => [
    `エージェントの${name}`,
    (from: Product) => editedByAgent(from, edit(from), '架空', 200),
  ]),
);
const others = { ...edits, ...agentEdits };

/** 端末を入れ替えても同じ結果になることを確かめて、まとめた結果を返す */
function both(mine: Product, theirs: Product, from: Product | null) {
  const left = mergeProducts({ base: from, mine, theirs });
  const right = mergeProducts({ base: from, mine: theirs, theirs: mine });
  expect(right.status).toBe(left.status);
  if (left.status === 'merged' && right.status === 'merged') {
    expect(right.product.asset).toEqual(left.product.asset);
    expect(right.product.lots).toEqual(left.product.lots);
    expect(right.product.quotes).toEqual(left.product.quotes);
    expect(right.product.benefits).toEqual(left.product.benefits);
    expect(right.product.note).toEqual(left.product.note);
    expect([...uncheckedItems(right.product)].sort()).toEqual(
      [...uncheckedItems(left.product)].sort(),
    );
    expect(parseProduct(JSON.stringify(left.product)).status).toBe('editable');
  }
  if (left.status === 'conflicted' && right.status === 'conflicted') {
    const keys = (conflicts: typeof left.conflicts) => conflicts.map(({ key }) => key).sort();
    expect(keys(right.conflicts)).toEqual(keys(left.conflicts));
  }
  return left;
}

describe.each(['stock-foreign', 'etf'] as const)('%s を選んだ端末と重なる', (type) => {
  const chosen = sort(type);

  it.each(Object.entries(others))('%s: どちらから見ても同じで、値が消えない', (name, edit) => {
    const other = edit(base);
    const result = both(chosen, other, base);
    const isBlocked = type === 'etf' && other.benefits !== undefined;
    if (isBlocked) {
      expect(result).toMatchObject({ status: 'conflicted', conflicts: [{ key: 'asset' }] });
      // どちらを選んでも、優待は消えず、記録は読める
      for (const side of ['mine', 'theirs'] as const satisfies readonly Side[]) {
        const picked = mergeProducts({ base, mine: chosen, theirs: other }, { asset: side });
        if (picked.status !== 'merged') throw new Error(picked.status);
        expect(picked.product.benefits).toEqual(other.benefits);
        expect(picked.product.asset?.type).toBe(side === 'mine' ? 'etf' : 'stock-foreign');
      }
      return;
    }
    if (result.status !== 'merged') throw new Error(`${name}: ${result.status}`);
    const merged = result.product;
    expect(merged.asset?.type).toBe(type);
    expect(merged.asset?.typeChosen).toBe(type === 'stock-foreign' ? true : undefined);
    expect(merged.asset?.code).toBe(other.asset?.code);
    expect(merged.asset?.profile).toEqual(other.asset?.profile);
    expect(merged.lots).toEqual(other.lots);
    expect(merged.quotes).toEqual(other.quotes);
    expect(merged.note).toBe(other.note);
    expect(merged.benefits).toEqual(other.benefits);
    expect(uncheckedItems(merged)).toEqual(expect.arrayContaining([...uncheckedItems(other)]));
  });

  it.each(Object.entries(others))('%s: 元の記録がなくても、どちらから見ても同じ', (_, edit) => {
    both(chosen, edit(base), null);
  });

  it.each(Object.entries(edits))(
    'エージェントが選んだ印は、人の端末が「%s」をしていても残る',
    (_, edit) => {
      const byAgent = editedByAgent(base, chosen, '架空', 100);
      const other = edit(base);
      // 優待があると ETF にできないので、人に聞く
      if (type === 'etf' && other.benefits !== undefined) return;
      const result = both(byAgent, other, base);
      if (result.status !== 'merged') throw new Error(result.status);
      expect(uncheckedItems(result.product)).toContain('asset');
    },
  );

  it('まとめた結果を、もう一度 古い控えとまとめても、前の種類に戻らない', () => {
    const first = both(chosen, edits.会社のこと?.(base) ?? base, base);
    if (first.status !== 'merged') throw new Error(first.status);
    const again = both(first.product, base, base);
    expect(again).toMatchObject({ product: { asset: first.product.asset } });
  });
});
