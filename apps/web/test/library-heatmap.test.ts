// 資産の内訳のヒートマップの並べ方 (docs/assets.md の A-2)。中身は架空のもの
import type { CalendarDate, LotFigures, Product } from '@torisetsu/domain/library';
import { assetTotal } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  type AssetGroup,
  type AssetHolding,
  type AssetWay,
  ASSET_WAYS,
  groupAssets,
  listAssets,
} from '../src/contexts/library/application/assets.ts';
import {
  type Box,
  heatmapOf,
  heatStep,
  SMALL_AREA,
  splitSmall,
  squarify,
} from '../src/contexts/library/application/heatmap.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const BOX = { x: 0, y: 0, width: 350, height: 430 };
const area = ({ width, height }: Box) => width * height;
const sum = (values: readonly number[]) => values.reduce((all, each) => all + each, 0);

/** はみ出さず、重ならない */
function expectTiled(placed: readonly Box[], { x, y, width, height }: Box): void {
  const SLACK = 1e-6;
  for (const [index, a] of placed.entries()) {
    expect(Math.min(a.width, a.height)).toBeGreaterThanOrEqual(0);
    expect(Math.min(a.x - x, a.y - y)).toBeGreaterThanOrEqual(-SLACK);
    expect(a.x + a.width).toBeLessThanOrEqual(x + width + SLACK);
    expect(a.y + a.height).toBeLessThanOrEqual(y + height + SLACK);
    for (const b of placed.slice(index + 1)) {
      const across = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const down = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(Math.min(across, down)).toBeLessThanOrEqual(SLACK);
    }
  }
}

describe('四角の並べ方', () => {
  const lay = (values: readonly number[], box: Box = BOX) =>
    squarify(values, (value) => value, box);

  it.each([
    ['1 件', [5]],
    ['2 件', [3, 1]],
    ['同じ額が 100 件', Array.from({ length: 100 }, () => 7)],
    ['額の違う 100 件', Array.from({ length: 100 }, (_, index) => 100 - index)],
    ['極端に小さいものが混じる', [1e12, 5e11, 3, 1, 1]],
    ['大きい順でない', [1, 50, 3, 20]],
  ])('%s でも、面積が額に比例し、すきまも重なりもない', (_, values) => {
    for (const box of [BOX, { x: 20, y: 5, width: 280, height: 430 }, { ...BOX, height: 6 }]) {
      const placed = lay(values, box);
      expect(placed.map(({ item }) => item)).toEqual(values);
      expectTiled(placed, box);
      expect(sum(placed.map(area))).toBeCloseTo(area(box), 3);
      for (const each of placed) {
        expect(area(each)).toBeCloseTo((area(box) * each.item) / sum(values), 3);
      }
    }
  });

  it('0 件、0 円だけ、幅のないところには、何も置かない', () => {
    expect(lay([])).toEqual([]);
    expect(lay([0, 0])).toEqual([]);
    expect(lay([1], { ...BOX, width: 0 })).toEqual([]);
    expect(lay([2, 0]).map(({ item }) => item)).toEqual([2]);
  });

  it('同じ額なら、細長くしない', () => {
    for (const { width, height } of lay(Array.from({ length: 12 }, () => 1))) {
      expect(Math.max(width / height, height / width)).toBeLessThan(2);
    }
  });
});

describe('小さい分のまとめ方', () => {
  const items = (values: readonly number[]) => values.map((value) => ({ value }));
  const split = (values: readonly number[]) => {
    const { kept, small } = splitSmall(items(values), ({ value }) => value, SMALL_AREA * 100);
    return [kept, small].map((each) => each.map(({ value }) => value));
  };

  it('小さいものが 2 つ以上なら分け、大きいものとは一緒にしない', () => {
    expect(split([97.6, 1.2, 0.7, 0.5])).toEqual([
      [97.6, 1.2],
      [0.7, 0.5],
    ]);
    expect(split([99.5, 0.5])).toEqual([[99.5, 0.5], []]);
    expect(split([99.2, 0.5, 0.3])).toEqual([[99.2], [0.5, 0.3]]);
    expect(split([])).toEqual([[], []]);
  });

  it('まとめても狭ければ、次に小さいものも一緒にする', () => {
    expect(split([96.2, 2, 1, 0.5, 0.3])).toEqual([
      [96.2, 2],
      [1, 0.5, 0.3],
    ]);
    expect(split([60, 36, 3.5, 0.5])).toEqual([
      [60, 36],
      [3.5, 0.5],
    ]);
  });

  it('ちょうど境の大きさは、まとめない', () => {
    expect(split([98, 1, 1])).toEqual([[98, 1, 1], []]);
  });
});

const entry = (name: string, product: Partial<Product> = {}) =>
  ({
    ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
    ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
    product: {
      ...{ format: 1, kind: 'asset', name, asset: { type: 'stock-jp' } },
      ...{ warranties: [], documents: [], editedAt: 1 },
      ...product,
    },
  }) satisfies ProductEntry;

const holding = (group: string, name: string, ...figures: LotFigures[]): AssetHolding => ({
  ...{ group, entry: entry(name), figures, total: assetTotal(figures) },
});
const group = (name: string, values: readonly (number | undefined)[]) => ({
  name,
  holdings: values.map((value, index) =>
    holding(name, `${name}${String(index)}`, { value, cost: 100 }),
  ),
});
const mapOf = (groups: readonly Pick<AssetGroup, 'name' | 'holdings'>[], width = 350) =>
  heatmapOf(groups, width, 430);
const namesIn = ({ holdings }: { holdings: readonly AssetHolding[] }) =>
  holdings.map(({ entry }) => entry.id);

describe('ヒートマップ', () => {
  it('まとまりごとに集め、名前を上に置く', () => {
    const { heads, tiles } = mapOf([group('株', [100, 300]), group('金', [200])]);
    expect(heads.map(({ name }) => name)).toEqual(['株', '金']);
    expect(tiles.map(namesIn)).toEqual([['株1'], ['株0'], ['金0']]);
    expectTiled([...heads.map(({ box }) => box), ...tiles], BOX);
    expect(sum([...heads.map(({ box }) => box), ...tiles].map(area))).toBeCloseTo(area(BOX), 3);
  });

  it('評価額の分からないものと 0 円のものは置かず、1 つもなければ空', () => {
    expect(mapOf([group('株', [undefined, 5, 0])]).tiles.map(namesIn)).toEqual([['株1']]);
    expect(mapOf([group('株', [undefined]), group('金', [0])])).toEqual({ heads: [], tiles: [] });
    expect(mapOf([])).toEqual({ heads: [], tiles: [] });
    expect(mapOf([group('株', [1])], 0).tiles).toEqual([]);
  });

  it('まとまりの小さい分は「ほか n 件」にし、どの銘柄も 1 度ずつ入る', () => {
    const { tiles } = mapOf([group('株', [10_000, 9000, 8, 9, 7]), group('金', [5000])]);
    const rest = tiles.find(({ holdings }) => holdings.length > 1);
    expect(rest && namesIn(rest)).toEqual(['株3', '株2', '株4']);
    expect(rest).toMatchObject({ group: '株', hasSiblings: true, total: { value: 24 } });
    expect(tiles.flatMap(namesIn).sort()).toEqual(['株0', '株1', '株2', '株3', '株4', '金0']);
  });

  it('小さいまとまりが並ぶときは「ほかのまとまり」に集め、銘柄には元のまとまりを残す', () => {
    const small = ['あ', 'い', 'う'].map((name) => group(name, [40]));
    const { heads, tiles } = mapOf([group('株', [30_000]), ...small]);
    expect(heads.map(({ name }) => name)).toEqual(['株']);
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({ group: 'ほかのまとまり', hasSiblings: false });
    expect(tiles[1]?.holdings.map((each) => each.group)).toEqual(['あ', 'い', 'う']);
  });

  it('幅 320 の画面に 100 件あっても、はみ出さず、狭い四角は 1 まとまりに 1 つまで', () => {
    const values = Array.from({ length: 50 }, (_, index) => Math.round(1e6 / (index + 1) ** 1.5));
    const { heads, tiles } = mapOf([group('株', values), group('投信', values)], 280);
    expectTiled([...heads.map(({ box }) => box), ...tiles], { ...BOX, width: 280 });
    expect(new Set(tiles.flatMap(namesIn)).size).toBe(100);
    expect(new Set(tiles.map(({ id }) => id)).size).toBe(tiles.length);
    for (const name of ['株', '投信']) {
      const narrow = tiles.filter((tile) => tile.group === name && area(tile) < SMALL_AREA);
      expect(narrow.length).toBeLessThanOrEqual(1);
    }
  });

  it('「ほか n 件」は、中の銘柄が替われば、別の四角になる', () => {
    const idOf = (values: readonly number[]) =>
      mapOf([group('株', values)]).tiles.find(({ holdings }) => holdings.length > 1)?.id;
    expect(idOf([10_000, 9000, 8, 9, 7])).toBe(idOf([10_000, 9000, 8, 9, 7]));
    expect(idOf([10_000, 9000, 8, 9, 7])).not.toBe(idOf([10_000, 9000, 8, 9]));
  });

  it('渡した並びを変えない', () => {
    const groups = [group('株', [1, 3, 2])];
    mapOf(groups);
    expect(groups[0]?.holdings.map(({ entry }) => entry.id)).toEqual(['株0', '株1', '株2']);
  });
});

it('色の段は、画面に出す小数 1 桁の割合で分ける', () => {
  const steps = [0, 0.0099, 0.00951, 0.01, 0.0994, 0.0996, 0.1, 0.249, 0.25, 9].map(heatStep);
  expect(steps).toEqual([
    ...['flat', 'up-1', 'up-1', 'up-1', 'up-1', 'up-2', 'up-2', 'up-2', 'up-3', 'up-3'],
  ]);
  expect([-0.0094, -0.01, -0.1, -0.25].map(heatStep)).toEqual([
    ...['flat', 'down-1', 'down-2', 'down-3'],
  ]);
  expect(heatStep(undefined)).toBe('flat');
});

describe('銘柄ごとの持ち分', () => {
  const TODAY = '2026-12-29' as CalendarDate;
  const quotes = (price: number) => [{ on: TODAY, price, checkedAt: 1 }];
  const CAR = entry('ほしぞら自動車', {
    lots: [
      { id: '1', holder: 'はると', quantity: 10, cost: 100 },
      { id: '2', holder: 'みお', quantity: 10, cost: 400 },
      { id: '3', holder: 'みお', quantity: 5 },
    ],
    quotes: quotes(200),
  });
  const DOLLARS = entry('Northwind Labs', {
    asset: { type: 'stock-foreign', typeChosen: true, currency: 'usd' },
    lots: [{ id: '4', holder: 'はると', quantity: 10, cost: 10, usdSen: 10_000 }],
    quotes: quotes(12),
  });
  const list = listAssets([CAR, DOLLARS], [], TODAY, false, [{ on: TODAY, sen: 15_000 }]);
  const holdings = (way: AssetWay) =>
    groupAssets(list, way, [], false).flatMap((group) => group.holdings);

  it('人で分けると、同じ銘柄も、額と増減をその人の分だけで出す', () => {
    const car = holdings('holder').filter((each) => each.entry === CAR);
    expect(car.map(({ group, total }) => [group, total.value, total.gain?.rate])).toEqual([
      ['はると', 2000, 1],
      ['みお', 3000, -0.5],
    ]);
    expect(car[1]?.total.uncosted).toBe(1);
  });

  it('分かれない分け方では、ドル建ても、一覧の行と同じ円の増減になる', () => {
    for (const { entry: each, total } of holdings('type')) {
      expect(total).toEqual(list.rows.find((row) => row.entry === each)?.total);
    }
    // 買ったときは 10,000 円、いまは 18,000 円。ドルでは +20%
    expect(holdings('type').find((each) => each.entry === DOLLARS)?.total.gain).toEqual({
      ...{ amount: 8000, rate: 0.8 },
    });
  });

  it('どの分け方でも、四角を足すと評価額の合計になる', () => {
    for (const way of Object.keys(ASSET_WAYS) as AssetWay[]) {
      const { tiles } = mapOf(groupAssets(list, way, [], false));
      expect(sum(tiles.map(({ total }) => total.value ?? 0))).toBe(list.total.value);
    }
  });
});
