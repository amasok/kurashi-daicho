// 車の記録と、資産の値段のグラフの、目盛りと縦の範囲 (docs/care.md の「車の記録」)

const RULES = {
  /** 目盛りの間の数の目安 */
  steps: 3,
  /** 四分位の幅の何倍まで離れていたら、飛び抜けているとみなすか */
  fence: 3,
  /** 四分位を使うのに要る点の数 */
  fencePoints: 5,
  /** 幅が狭すぎるときに、代わりに使う幅。真ん中の値に掛ける */
  leastSpread: 0.1,
  /**
   * 折れ線の縦の幅の、いちばん小さい値。真ん中の値に掛ける。割り算の端数の違いだけを、大きな動きに見せない。
   * 幅が 0 に近いと、目盛りが 1 本になって、置く所も決まらない
   */
  leastRange: 0.02,
  /** 点が少なくても、真ん中の値のこの倍より大きいか、この分の 1 より小さければ、飛び抜けている */
  ratio: 2,
} as const;

/** 1・2・5 に 10 を掛けていった数のうち、`least` より小さくないもの */
function niceStep(least: number): number {
  const power = 10 ** Math.floor(Math.log10(least));
  return ([1, 2, 5].find((step) => step * power >= least * 0.999) ?? 10) * power;
}

/** 小数の小さなずれを落とす */
const settled = (value: number): number => Number(value.toPrecision(12));

export interface Scale {
  readonly low: number;
  readonly high: number;
  readonly ticks: readonly number[];
}

function scaleOf(low: number, high: number, step: number): Scale {
  const [first, last] = [Math.floor(settled(low / step)), Math.ceil(settled(high / step))];
  const ticks = Array.from({ length: last - first + 1 }, (_, index) =>
    settled((first + index) * step),
  );
  return { low: ticks[0] ?? 0, high: ticks.at(-1) ?? 0, ticks };
}

/** 棒の縦の範囲。0 から始める。円なので、目盛りは 1 より細かくしない */
export function barScale(values: readonly number[]): Scale {
  const high = Math.max(1, ...values);
  return scaleOf(0, high, Math.max(1, niceStep(high / RULES.steps)));
}

export interface LineScale extends Scale {
  /** 飛び抜けていて、範囲から外した点の番号 */
  readonly outside: ReadonlySet<number>;
}

/**
 * 折れ線の縦の範囲。飛び抜けた値に合わせると、ほかの動きがつぶれて読めないので、範囲から外す。
 * 0 からは始めない
 * @param guide 平均など、線を引く値。必ず範囲に入れる
 * @param keepsAll 飛び抜けた値も、範囲に入れる
 */
export function lineScale(values: readonly number[], guide?: number, keepsAll = false): LineScale {
  const outside = keepsAll ? new Set<number>() : outliersOf(values);
  const inside = values.filter((_, index) => !outside.has(index));
  if (guide !== undefined) inside.push(guide);
  const [least, most] = [Math.min(...inside), Math.max(...inside)];
  const middle = (least + most) / 2;
  const range = Math.max(most - least, middle * RULES.leastRange) || 1;
  const low = Math.max(0, middle - range / 2);
  return { ...scaleOf(low, low + range, niceStep(range / RULES.steps)), outside };
}

function outliersOf(values: readonly number[]): ReadonlySet<number> {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (share: number) => {
    const place = (sorted.length - 1) * share;
    const [low = 0, high = low] = [sorted[Math.floor(place)], sorted[Math.ceil(place)]];
    return low + (high - low) * (place % 1);
  };
  const [first, middle, third] = [at(0.25), at(0.5), at(0.75)];
  const room =
    sorted.length >= RULES.fencePoints
      ? Math.max(third - first, middle * RULES.leastSpread) * RULES.fence
      : Infinity;
  const found = values.flatMap((value, index) => {
    const isFar = value > third + room || value < first - room;
    const isTimes = value > middle * RULES.ratio || value < middle / RULES.ratio;
    return isFar || isTimes ? [index] : [];
  });
  // 2 つでは、どちらが飛び抜けているのか分からない。線を引けなくなるほど外すのもやめる
  return new Set(values.length - found.length < 2 ? [] : found);
}
