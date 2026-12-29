import { isBond, ONE, PAR, roundedYen, scaled } from './asset.ts';
import { addMonths, type CalendarDate, dateInJapan } from './calendar-date.ts';
import { heldLots, isEmptied, isHeld } from './holding.ts';
import { accepts, kindOf } from './kinds.ts';
import type { Asset, Bond, NewerProduct, Product } from './product.ts';

// 債券の利子・満期・変動する利率 (docs/assets.md の「債券」)。記録に足す・直すのは `asset-record.ts`

type AnyProduct = Product | NewerProduct;

/** 利率の 100 %。`Bond` の `rate` は、0.001 % を 1 とする整数 */
export const WHOLE_RATE = 100_000;
export const isBondRate = (rate: number): boolean =>
  Number.isInteger(rate) && rate >= 0 && rate <= WHOLE_RATE;

/** 債券でなければ undefined */
export const bondOf = (asset: Asset | undefined): Bond | undefined =>
  isBond(asset) ? asset?.bond : undefined;

/** 利子の入る月。重なりを除いた、月の順。範囲を外れたものは入れない */
export const interestMonths = ({ months }: Pick<Bond, 'months'>): number[] =>
  [...new Set(months)]
    .filter((month) => Number.isInteger(month) && month >= 1 && month <= 12)
    .sort((a, b) => a - b);

/** 利子の計算に使う利率と月。利子がないか、範囲を外れていれば undefined */
export function interestOf(
  asset: Asset | undefined,
): { readonly rate: number; readonly months: readonly number[] } | undefined {
  const bond = bondOf(asset);
  if (!bond || !isBondRate(bond.rate) || bond.rate === 0) return undefined;
  const months = interestMonths(bond);
  return months.length > 0 ? { rate: bond.rate, months } : undefined;
}

type Interest = NonNullable<ReturnType<typeof interestOf>>;

/**
 * 1 回の利子 (円)。額面 × 利率 ÷ 年の回数を、整数のまま計算して、最後に 1 度だけ四捨五入する
 * @param face 額面 (円)
 */
export const interestYen = (face: number, { rate, months }: Interest): number | undefined =>
  roundedYen(scaled(face) * BigInt(rate), ONE * BigInt(WHOLE_RATE * months.length));

/** 額面 100 円あたりの、1 回の利子。見せるためと、入った利子の初めの値のために、小数 4 桁に丸めてある */
export function interestPerPar({ rate, months }: Interest): number {
  const [top, bottom] = [BigInt(rate * PAR) * ONE, BigInt(WHOLE_RATE * months.length)];
  const rounded = (top * 2n + bottom) / (bottom * 2n);
  // 利子があるのに、0 円とはしない
  return Number(rounded > 0n ? rounded : 1n) / Number(ONE);
}

/** 満期の日が来たか */
export const isMatured = (asset: Asset | undefined, today: CalendarDate): boolean => {
  const bond = bondOf(asset);
  return bond !== undefined && bond.maturesOn <= today;
};

/** 満期を知らせる日数の、初めの値 */
export const INITIAL_MATURITY_NOTICE: readonly number[] = [30, 7];

/** 期限の画面と通知に出す、満期。持ち分をまだ入れていないものにも出し、全部売ったものには出さない */
export function maturityOf(
  product: AnyProduct,
): { readonly dueOn: CalendarDate; readonly notice: readonly number[] } | undefined {
  const bond = bondOf(product.asset);
  if (!bond || !accepts(kindOf(product), 'asset')) return undefined;
  // 売買と数が合わないものも、持っている。満期を見落とさないように出す
  const lots = heldLots(product);
  if (lots.length > 0 && lots.every(isEmptied)) return undefined;
  return { dueOn: bond.maturesOn, notice: bond.notice ?? INITIAL_MATURITY_NOTICE };
}

/** 満期が来て、「返ってきた」を押すのを待っているか */
export function awaitsReturn(product: AnyProduct, today: CalendarDate): boolean {
  const maturity = maturityOf(product);
  return maturity !== undefined && maturity.dueOn <= today;
}

const DAY = 24 * 60 * 60 * 1000;
const monthOf = (on: string): string => on.slice(0, 7);
const monthStart = (on: CalendarDate) => `${monthOf(on)}-01` as CalendarDate;

/**
 * 変動金利の利率を、確かめ直すか。新しい利率は、利子の入った次の回から使うので、利子の入る月が終わってから
 * 確かめる。その月のうちに替えると、これから入る利子まで、新しい利率で計算してしまう。次の利子がなければ、
 * もう確かめない
 */
export function needsRate(product: AnyProduct, now: number, today: CalendarDate): boolean {
  const { asset } = product;
  const bond = bondOf(asset);
  if (bond?.floating !== true || !heldLots(product).some(isHeld)) return false;
  const months = interestMonths(bond);
  if (monthOf(bond.maturesOn) <= monthOf(today)) return false;
  // 今月から満期の月までに、利子の入る月が 1 つでもあるか
  const ahead = Array.from({ length: 12 }, (_, index) => addMonths(monthStart(today), index));
  if (!ahead.some((on) => months.includes(Number(on.slice(5, 7))) && on <= bond.maturesOn)) {
    return false;
  }
  const checkedAt = asset?.rateCheckedAt;
  // 時計の進んだ端末で入れたものが、いつまでも新しく見えないように
  if (checkedAt === undefined || checkedAt - now >= DAY) return true;
  let since = monthStart(today);
  while (!months.includes(Number(addMonths(since, -1).slice(5, 7)))) since = addMonths(since, -1);
  return dateInJapan(checkedAt) < since;
}
