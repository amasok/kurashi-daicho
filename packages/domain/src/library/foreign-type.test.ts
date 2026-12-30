// 「海外株・ETF」を、海外株と ETF に分け直す (docs/assets.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { editedByAgent, markItemChecked, uncheckedItems } from './agent-mark.ts';
import { canChangeType, sortForeign, withAsset, withProfile } from './asset-record.ts';
import { ASSET_TYPES, assetTypeName, initialPer, isStock, isUnsorted } from './asset.ts';
import type { ForeignType } from './currency.ts';
import { parseProduct as parsePrevious } from './before-place.fixture.ts';
import { mergeProducts, type Side } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import { matchesSearch, searchKeys } from './search.ts';
import { date, stock } from './test-support.ts';

const old: Product = {
  ...stock,
  asset: { type: 'stock-foreign', code: 'ZZZZ', region: '米国', sector: '架空' },
};
const done = (changed: Product | string): Product => {
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
};
const sorted = (type: ForeignType, from = old, at = 2000) => done(sortForeign(from, type, at));
const merged = (mine: Product, theirs: Product, base: Product | null = old) => {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(result.status);
  return result.product;
};
const benefits: Product['benefits'] = [
  { id: 'b00000000001', name: '架空の券', kind: 'amount', months: [3], steps: [{ quantity: 1 }] },
];

describe('種類', () => {
  it('前からのものは「海外株・ETF」のままで、選ぶと 1 度だけ替わる。ほかの値は変わらない', () => {
    expect(isUnsorted(old.asset)).toBe(true);
    expect(old.asset && assetTypeName(old.asset)).toBe('海外株・ETF');
    for (const [type, name] of [
      ['stock-foreign', '海外株'],
      ['etf', 'ETF'],
    ] as const) {
      const after = sorted(type);
      expect(after.asset && assetTypeName(after.asset)).toBe(name);
      expect(isUnsorted(after.asset)).toBe(false);
      const mark = type === 'stock-foreign' ? { typeChosen: true } : {};
      expect(after).toEqual({ ...old, asset: { ...old.asset, type, ...mark }, editedAt: 2000 });
      expect(sortForeign(after, 'etf', 3000)).toBe('invalid');
      expect(parseProduct(JSON.stringify(after))).toEqual({ status: 'editable', product: after });
    }
    expect(sortForeign(stock, 'etf', 3000)).toBe('invalid');
  });

  it('編集で保存しても、選んだことにはならない。新しく海外株にしたものは、選んだことになる', () => {
    const { type = '', code = '' } = old.asset ?? {};
    const kept = done(withAsset(old, { type, code, region: '世界' }, 5));
    expect(isUnsorted(kept.asset)).toBe(true);
    const chosen = done(withAsset(old, { type, code, typeChosen: true }, 5));
    expect(chosen.asset).toEqual({ type: 'stock-foreign', typeChosen: true, code: 'ZZZZ' });
    // 一度選んだものは、前のままに戻らない
    expect(done(withAsset(chosen, { type, code, typeChosen: false }, 5)).asset?.typeChosen).toBe(
      true,
    );
    expect(done(withAsset(stock, { type }, 5)).asset?.typeChosen).toBe(true);
    // ほかの種類には、印を残さない
    expect(done(withAsset(chosen, { type: 'etf', typeChosen: true }, 5)).asset).toEqual({
      type: 'etf',
    });
  });

  it('ETF は株と同じ 1 つ分で、株主優待だけがない。優待があれば、ETF にできない', () => {
    expect(ASSET_TYPES).toContain('etf');
    expect(initialPer('etf')).toBe(1);
    expect(isStock({ type: 'etf' })).toBe(false);
    const given = { ...old, benefits };
    expect(canChangeType(given, 'etf')).toBe(false);
    expect(sortForeign(given, 'etf', 5)).toBe('invalid');
    expect(sorted('stock-foreign', given).benefits).toEqual(benefits);
  });

  it('エージェントが書いた銘柄のことを、種類を選んだだけで、確かめたことにしない', () => {
    const written = editedByAgent(
      old,
      { ...old, asset: { ...old.asset, type: 'stock-foreign', sector: '別' } },
      '架空',
      5,
    );
    expect(uncheckedItems(written)).toEqual(['asset']);
    expect(uncheckedItems(sorted('etf', written))).toEqual(['asset']);
  });

  it('「海外株・ETF」で、まだ選んでいないものだけを探せる', () => {
    const finds = (product: Product, query: string) => matchesSearch(searchKeys(product), query);
    expect(finds(old, '海外株・ETF')).toBe(true);
    for (const type of ['stock-foreign', 'etf'] as const) {
      expect(finds(sorted(type), '海外株・ETF')).toBe(false);
    }
    expect(finds(sorted('stock-foreign'), '海外株')).toBe(true);
    expect(finds(sorted('etf'), 'ETF')).toBe(true);
  });

  it('公開済みの版で直しても、選んだことが消えない', () => {
    for (const type of ['stock-foreign', 'etf'] as const) {
      const read = parsePrevious(JSON.stringify(sorted(type)));
      if (read.status !== 'editable') throw new Error(read.status);
      const edited = { ...read.product, name: '新しい名前' };
      expect(parseProduct(JSON.stringify(edited))).toMatchObject({
        product: { name: '新しい名前', asset: sorted(type).asset },
      });
    }
  });
});

describe('2 台の重なり', () => {
  const profile = done(withProfile(old, { text: '架空の文', on: date('2026-12-20') }, 3000));

  it.each(['stock-foreign', 'etf'] as const)(
    '片方が %s を選び、もう片方が銘柄のことを直しても、聞かずに両方が残る',
    (type) => {
      const expected = { ...sorted(type).asset, profile: profile.asset?.profile };
      expect(merged(sorted(type), profile).asset).toEqual(expected);
      expect(merged(profile, sorted(type)).asset).toEqual(expected);
      // 直していなければ、選んだほうになる。元が分からなくても同じ
      for (const base of [old, null]) {
        expect(merged(sorted(type), old, base).asset).toEqual(sorted(type).asset);
        expect(merged(old, sorted(type), base).asset).toEqual(sorted(type).asset);
      }
    },
  );

  it('両方が同じほうを選び、片方がほかも直していれば、聞かずにまとめる', () => {
    for (const type of ['stock-foreign', 'etf'] as const) {
      const both = sorted(type, profile);
      expect(merged(sorted(type), both).asset).toEqual(both.asset);
      expect(merged(both, sorted(type)).asset).toEqual(both.asset);
    }
  });

  it('別のほうを選んだら、人に聞く', () => {
    const [mine, theirs] = [sorted('etf'), sorted('stock-foreign')];
    expect(mergeProducts({ base: old, mine, theirs })).toMatchObject({
      status: 'conflicted',
      conflicts: [{ key: 'asset', mine: { type: 'etf' }, theirs: { typeChosen: true } }],
    });
    for (const [side, type] of [
      ['mine', 'etf'],
      ['theirs', 'stock-foreign'],
    ] as const satisfies readonly (readonly [Side, string])[]) {
      expect(mergeProducts({ base: old, mine, theirs }, { asset: side })).toMatchObject({
        product: { asset: { type } },
      });
    }
  });

  it('片方が ETF にし、もう片方が優待を足したら、黙ってまとめずに聞く', () => {
    const given = { ...old, benefits, editedAt: 3000 };
    for (const [mine, theirs] of [
      [sorted('etf'), given],
      [given, sorted('etf')],
    ] as const) {
      expect(mergeProducts({ base: old, mine, theirs })).toMatchObject({
        conflicts: [{ key: 'asset' }],
      });
    }
    expect(merged(sorted('stock-foreign'), given)).toMatchObject({
      asset: { typeChosen: true },
      benefits,
    });
  });

  it('エージェントが振り分けたことは、もう片方が何をしていても「確かめていない」に残る', () => {
    const byAgent = editedByAgent(old, sorted('etf'), '架空', 5);
    expect(uncheckedItems(byAgent)).toEqual(['asset']);
    for (const other of [old, { ...old, note: '別' }, profile]) {
      expect(uncheckedItems(merged(other, byAgent))).toEqual(['asset']);
      expect(uncheckedItems(merged(byAgent, other))).toEqual(['asset']);
    }
  });

  it('元から印があり、人が確かめた間にエージェントが振り分けても、印が残る', () => {
    const marked = editedByAgent(
      old,
      done(withAsset(old, { type: 'stock-foreign', code: 'YYYY' }, 5)),
      '架空',
      5,
    );
    const confirmed = markItemChecked(marked, 'asset');
    const byAgent = editedByAgent(marked, sorted('etf', marked), '架空', 9);
    expect(uncheckedItems(merged(confirmed, byAgent, marked))).toEqual(['asset']);
    expect(uncheckedItems(merged(byAgent, confirmed, marked))).toEqual(['asset']);
    // 振り分けたのが人なら、確かめたほうに従う
    const byHuman = sorted('etf', marked);
    expect(uncheckedItems(merged(confirmed, byHuman, marked))).toEqual([]);
    expect(uncheckedItems(merged(byHuman, confirmed, marked))).toEqual([]);
  });

  it('人が振り分けている間にエージェントが会社のことを書いたら、その印も残る', () => {
    const byAgent = editedByAgent(old, profile, '架空', 5);
    expect(uncheckedItems(merged(sorted('etf'), byAgent))).toEqual(['asset']);
    expect(uncheckedItems(merged(byAgent, sorted('etf')))).toEqual(['asset']);
  });
});
