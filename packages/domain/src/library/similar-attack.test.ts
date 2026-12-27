import { describe, expect, it } from 'vitest';
import { similarTo } from './similar.ts';

const isSimilar = (
  a: { name: string; model?: string },
  b: { name: string; model?: string },
): boolean => similarTo(a)(b);

describe('似たものの判定の境界', () => {
  it.each([
    ['全角の英数字と空白', 'ＫＴ　１', 'kt1'],
    ['全角のハイフンと長いダッシュ', 'KT－1—2', 'kt12'],
    ['マイナス記号', 'KT−1', 'KT-1'],
    ['半角カナと濁点', 'ﾎﾟｯﾄ1', 'ポット1'],
    ['ひらがなとカタカナ', 'ぽっと', 'ポット'],
  ])('%s をそろえて、型番も名前も同じとみなす', (_label, left, right) => {
    expect(isSimilar({ name: 'a', model: left }, { name: 'b', model: right })).toBe(true);
    expect(isSimilar({ name: left }, { name: right })).toBe(true);
  });

  it('ハイフンと空白だけの型番は、ないものとみなして、名前で比べる', () => {
    for (const model of ['-', '−', '　', ' - ', '―']) {
      expect(isSimilar({ name: '架空のケトル', model }, { name: '架空のケトル', model: 'K' })).toBe(
        true,
      );
      expect(isSimilar({ name: '架空の炊飯器', model }, { name: '架空のケトル', model })).toBe(
        false,
      );
    }
  });

  it('ハイフンと空白だけの名前は、ほかの名前に含まれるとみなさない', () => {
    expect(isSimilar({ name: '-' }, { name: '架空のケトル' })).toBe(false);
    expect(isSimilar({ name: '架空のケトル' }, { name: '―' })).toBe(false);
    expect(isSimilar({ name: '-' }, { name: '-' })).toBe(true);
    expect(isSimilar({ name: '-' }, { name: '--' })).toBe(false);
  });
});
