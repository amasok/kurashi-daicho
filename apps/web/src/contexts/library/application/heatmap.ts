import { type AssetTotal, assetTotal } from '@torisetsu/domain/library';
import type { AssetGroup, AssetHolding } from './assets.ts';

// 資産の内訳のヒートマップで、四角をどこに置くか (docs/assets.md の A-2)。長さは px

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Placed<T> extends Box {
  readonly item: T;
}

/**
 * 正方形に近い四角で、すきまなく埋める (squarified treemap)。面積は `valueOf` に比例する
 * @param items 大きい順。0 以下のものは置かない
 */
export function squarify<T>(
  items: readonly T[],
  valueOf: (item: T) => number,
  { x, y, width, height }: Box,
): Placed<T>[] {
  if (!(width > 0 && height > 0)) return [];
  const placed: Placed<T>[] = [];
  let rest = items.map((item) => ({ item, value: valueOf(item) })).filter(({ value }) => value > 0);
  let left = rest.reduce((sum, { value }) => sum + value, 0);
  while (rest.length > 0) {
    const isWide = width >= height;
    const side = isWide ? height : width;
    const scale = (width * height) / left;
    // 1 列に足していき、いちばん細長い四角が、もっと細長くなる手前で止める
    let count = 0;
    let sum = 0;
    let best = Infinity;
    let [least, most] = [Infinity, 0];
    for (const { value } of rest) {
      [least, most] = [Math.min(least, value), Math.max(most, value)];
      const area = (sum + value) * scale;
      const worst = Math.max(
        (side ** 2 * most * scale) / area ** 2,
        area ** 2 / (side ** 2 * least * scale),
      );
      if (worst > best) break;
      best = worst;
      sum += value;
      count += 1;
    }
    // どの値も極端に小さく、比べられないとき
    if (count === 0) break;
    const row = rest.slice(0, count);
    rest = rest.slice(count);
    // 端は引き算の残りにそろえて、小数の誤差ではみ出させない
    const depth = rest.length === 0 ? Math.max(width, height) : (sum * scale) / side;
    let at = 0;
    row.forEach(({ item, value }, index) => {
      const length = index === row.length - 1 ? side - at : (side * value) / sum;
      placed.push(
        isWide
          ? { item, x, y: y + at, width: depth, height: length }
          : { item, x: x + at, y, width: length, height: depth },
      );
      at += length;
    });
    if (isWide) {
      x += depth;
      width = Math.max(0, width - depth);
    } else {
      y += depth;
      height = Math.max(0, height - depth);
    }
    left = rest.reduce((all, { value }) => all + value, 0);
  }
  return placed;
}

/** 大きい順 */
const byValue =
  <T>(value: (item: T) => number) =>
  (a: T, b: T): number =>
    value(b) - value(a);

/** これより狭い四角 (px²) は、指で押しにくい。およそ 32 px 四方 */
export const SMALL_AREA = 1000;

/** まとめた四角も押しにくいときに、一緒にまとめてよい四角の広さ。およそ 63 px 四方 */
const JOINABLE_AREA = SMALL_AREA * 4;

/**
 * 四角が小さくなりすぎるものを分ける。まとめても狭ければ、次に小さいものも、大きすぎなければ一緒にする。
 * 2 つにならなければ、まとめない
 */
export function splitSmall<T>(
  items: readonly T[],
  valueOf: (item: T) => number,
  area: number,
): { readonly kept: readonly T[]; readonly small: readonly T[] } {
  const total = items.reduce((sum, item) => sum + valueOf(item), 0);
  const areaOf = (value: number) => (value * area) / total;
  const small = new Set<T>();
  let sum = 0;
  for (const item of [...items].sort(byValue(valueOf)).reverse()) {
    const size = areaOf(valueOf(item));
    const joins = small.size > 0 && areaOf(sum) < SMALL_AREA && size <= JOINABLE_AREA;
    if (size >= SMALL_AREA && !joins) break;
    small.add(item);
    sum += valueOf(item);
  }
  return small.size < 2
    ? { kept: items, small: [] }
    : {
        kept: items.filter((item) => !small.has(item)),
        small: items.filter((item) => small.has(item)),
      };
}

export interface HeatTile extends Box {
  /** 分け方が同じなら、並べ直しても変わらない */
  readonly id: string;
  /** まとまりの名前 */
  readonly group: string;
  /** 1 つなら銘柄、2 つ以上なら「ほか n 件」。額の多い順 */
  readonly holdings: readonly AssetHolding[];
  /** 同じまとまりに、ほかの四角がある */
  readonly hasSiblings: boolean;
  /** `holdings` の合計 */
  readonly total: AssetTotal;
}

export interface Heatmap {
  /** まとまりの名前。入らないほど狭いまとまりには出さない */
  readonly heads: readonly { readonly name: string; readonly box: Box }[];
  readonly tiles: readonly HeatTile[];
}

const HEAD_HEIGHT = 20;
const OTHER_GROUPS = 'ほかのまとまり';

interface Block {
  /** 小さいまとまりを合わせたものなら undefined */
  readonly name: string | undefined;
  readonly holdings: readonly AssetHolding[];
}

const valueOf = ({ total }: Pick<AssetHolding, 'total'>): number => total.value ?? 0;
const sumOf = ({ holdings }: Pick<Block, 'holdings'>): number =>
  holdings.reduce((sum, holding) => sum + valueOf(holding), 0);

/** 評価額の分かる持ち分だけを並べる。まとまりごとに集め、その中に銘柄を置く */
export function heatmapOf(
  groups: readonly Pick<AssetGroup, 'name' | 'holdings'>[],
  width: number,
  height: number,
): Heatmap {
  const blocks = groups
    .map(({ name, holdings }): Block => {
      const valued = holdings.filter((holding) => valueOf(holding) > 0);
      return { name, holdings: valued.sort(byValue(valueOf)) };
    })
    .filter(({ holdings }) => holdings.length > 0);
  const { kept, small } = splitSmall(blocks, sumOf, width * height);
  const others: Block = {
    name: undefined,
    holdings: small.flatMap(({ holdings }) => holdings).sort(byValue(valueOf)),
  };
  const all = [...kept, ...(small.length > 0 ? [others] : [])].sort(byValue(sumOf));
  const placed = squarify(all, sumOf, { x: 0, y: 0, width, height }).map(({ item, ...box }) => {
    const head = box.width > 44 && box.height > 58 ? HEAD_HEIGHT : 0;
    const inner = { ...box, y: box.y + head, height: box.height - head };
    return {
      heads: head > 0 ? [{ name: item.name ?? OTHER_GROUPS, box: { ...box, height: head } }] : [],
      tiles: tilesIn(item, inner),
    };
  });
  return {
    heads: placed.flatMap(({ heads }) => heads),
    tiles: placed.flatMap(({ tiles }) => tiles),
  };
}

function tilesIn({ name, holdings }: Block, box: Box): HeatTile[] {
  const { kept, small } = splitSmall(holdings, valueOf, box.width * box.height);
  const items = [...kept.map((holding) => [holding]), ...(small.length > 0 ? [small] : [])];
  const valueIn = (item: readonly AssetHolding[]) => sumOf({ holdings: item });
  return squarify(items.sort(byValue(valueIn)), valueIn, box).map(({ item, ...place }) => {
    const [first, ...others] = item;
    return {
      ...place,
      id: JSON.stringify(
        first && others.length === 0 ? [first.group, first.entry.id] : [name ?? null],
      ),
      group: (others.length === 0 ? first?.group : name) ?? OTHER_GROUPS,
      holdings: item,
      hasSiblings: items.length > 1,
      total: assetTotal(item.flatMap(({ figures }) => figures)),
    };
  });
}

export type HeatStep = 'down-3' | 'down-2' | 'down-1' | 'flat' | 'up-1' | 'up-2' | 'up-3';

/** 色の段。画面の割合は小数 1 桁なので、同じ桁に丸めてから分け、数字と色を食い違わせない */
export function heatStep(rate: number | undefined): HeatStep {
  const percent = Math.round(Math.abs(rate ?? 0) * 1000) / 10;
  if (rate === undefined || percent < 1) return 'flat';
  return `${rate > 0 ? 'up' : 'down'}-${percent < 10 ? '1' : percent < 25 ? '2' : '3'}`;
}
