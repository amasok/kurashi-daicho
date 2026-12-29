// 売買の重なりを、金額を隠して見せる。値は架空のもの
import type { Conflict, Trade } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { showsAmount, sideText } from '../src/contexts/library/ui/messages.ts';

const gold = {
  id: '000000000101',
  lotId: '000000000001',
  on: '2026-02-03',
  kind: 'buy',
  quantity: 7,
  price: 12_345.6789,
  weight: 500,
} as Trade;

const conflictOf = (mine: Trade | undefined, theirs: Trade | undefined) =>
  ({ key: `trade:${gold.id}`, item: 'trade', mine, theirs }) as Conflict;

describe('売買の重なりを、金額を隠して見せる', () => {
  const asset = { asset: { type: 'gold' } };
  const adjusted = { ...gold, kind: 'adjust', cost: 9_876, price: undefined } as unknown as Trade;

  it.each([
    ['買った', gold],
    ['数を合わせた', adjusted],
    ['知らない種類', { ...gold, kind: '配った' }],
  ])('%s記録は、日付のほかに、数・値段・重さが出ない', (_, trade) => {
    const conflict = conflictOf(trade, undefined);
    expect(showsAmount(conflict)).toBe(true);
    const shown = sideText(conflict, 'mine', asset, asset, true);
    // 「1 g」は、値段の単位
    expect(shown.replace('2026年2月3日', '').replaceAll('1 g', '')).not.toMatch(/\d/);
    expect(sideText(conflict, 'theirs', asset, asset, true)).toBe('なし');
    expect(sideText(conflict, 'mine', asset, asset, false)).toContain('7 本');
  });
});
