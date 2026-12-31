// いま売ったときの税の目安 (docs/assets.md の「いま売ったときの税金」)
import { describe, expect, it } from 'vitest';
import { ASSET_TYPES, WRAPPERS } from './asset.ts';
import { gainGroupOf, gainsByPerson } from './gain-tax.ts';

describe('どの組に入るか', () => {
  it('20.315 % に入るのは、並べた種類の、特定口座・一般口座・区分なしだけ', () => {
    const taxed = [...ASSET_TYPES, 'cash', 'ETF', ''].flatMap((type) =>
      [...WRAPPERS, undefined, 'new-wrapper'].flatMap((wrapper) =>
        gainGroupOf({ type }, wrapper === undefined ? {} : { wrapper }) === 'taxed'
          ? [`${type} ${String(wrapper)}`]
          : [],
      ),
    );
    expect(taxed).toEqual(
      ['stock-jp', 'stock-foreign', 'etf', 'fund', 'bond', 'mmf'].flatMap((type) =>
        ['specific', 'general', 'undefined'].map((wrapper) => `${type} ${wrapper}`),
      ),
    );
  });

  it.each([
    ['stock-jp', 'nisa-old', 'nisa'],
    ['fund', 'nisa-tsumitate', 'nisa'],
    ['other', 'nisa-growth', 'nisa'],
    ['fund', 'ideco', 'ideco'],
    ['other', 'ideco', 'ideco'],
    ['other', 'specific', 'other'],
    // 金と暗号資産には区分がないので、残っていても見ない
    ['gold', 'nisa-growth', 'other'],
    ['crypto', 'specific', 'other'],
    ['stock-jp', 'nisa-new', 'unknown'],
    ['cash', 'specific', 'unknown'],
  ])('%s の %s は %s', (type, wrapper, group) => {
    expect(gainGroupOf({ type }, { wrapper })).toBe(group);
  });

  it('種類が分からなければ、税を決めつけない', () => {
    expect(gainGroupOf(undefined, {})).toBe('unknown');
  });
});

describe('人ごとの税', () => {
  it('損と得は 1 人の中でだけ差し引き、損の人の税は 0 円', () => {
    expect(
      gainsByPerson([
        { holder: 'はると', gain: 150_000 },
        { holder: 'みお', gain: -80_000 },
        { holder: ' ハルト ', gain: -50_000 },
        { holder: undefined, gain: 1000 },
        { holder: ' ', gain: 2000 },
      ]),
    ).toEqual([
      { holder: 'はると', gain: 100_000, tax: 20_315 },
      { holder: 'みお', gain: -80_000, tax: 0 },
      { holder: undefined, gain: 3000, tax: 609 },
    ]);
  });

  it('大きな額でも誤差を出さず、1 円未満を切り捨てる', () => {
    const [person] = gainsByPerson([{ gain: 9_007_199_254_740_991 }]);
    expect(person?.tax).toBe(1_829_812_528_600_632);
    expect(gainsByPerson([{ gain: 4 }])[0]?.tax).toBe(0);
    expect(gainsByPerson([{ gain: 5 }])[0]?.tax).toBe(1);
  });
});
