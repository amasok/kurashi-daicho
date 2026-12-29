import { type CalendarDate, daysBetween } from '../library/index.ts';

// ドル円のレート (docs/assets.md の「種類の分け直しとドル建て」)。欧州中央銀行 (ECB) の参照レートから計算したもの

/** その日の、1 ドルが何銭か。162.79 円なら 16279 */
export interface UsdRate {
  readonly on: CalendarDate;
  readonly sen: number;
}

/** レートがある、いちばん古い日。ECB がユーロの参照レートを出し始めた日 */
export const FIRST_RATE_ON = '1999-01-04' as CalendarDate;

/** 20 円から 1,000 円まで。桁の違う値を採らないための幅で、いままでの値は 75 円から 164 円 */
const MIN_SEN = 2_000;
const MAX_SEN = 100_000;
export const isUsdSen = (sen: number): boolean =>
  Number.isInteger(sen) && sen >= MIN_SEN && sen <= MAX_SEN;

/**
 * 1 ユーロあたりのドルと円から、1 ドルの円を出す。銭に四捨五入する。元の値が 5 桁なので、それより細かくしない
 * @returns 使えない値なら undefined
 */
export function usdSenOf(perEuro: { readonly usd: number; readonly jpy: number }) {
  const sen = Math.round((perEuro.jpy / perEuro.usd) * 100);
  return isUsdSen(sen) ? sen : undefined;
}

/** 1 日で動きうる幅 (%)。1 日の動きは、1999 年からでいちばん大きくて 4.5 % */
const JUMP = 10;
/** 前の値から間が空くほど、広げる。広げないと、本当に大きく動いた後は、いつまでも採れなくなる */
const JUMP_PER_DAY = 1;

/** 前の値の次に来てよい値か。前の値より後の日で、離れすぎていない */
export function follows(previous: UsdRate, { on, sen }: UsdRate): boolean {
  if (on <= previous.on || !isUsdSen(sen)) return false;
  const width = JUMP + JUMP_PER_DAY * (daysBetween(previous.on, on) - 1);
  return Math.abs(sen - previous.sen) * 100 <= previous.sen * width;
}

/** 日付の順にして、同じ日は 1 つにする。後に渡したほうを使う */
export function mergeRates(...lists: readonly (readonly UsdRate[])[]): readonly UsdRate[] {
  const found = new Map(lists.flat().map((rate) => [rate.on, rate]));
  return [...found.values()].sort((a, b) => (a.on < b.on ? -1 : 1));
}

/** 休みの日に使う、前の営業日までの長さ。ECB の休みは続いても 4 日で、取れなかった日が少しあっても足りる */
const MAX_GAP = 10;

/**
 * その日のレート。休みの日なら、その前の営業日のもの。どの日のものかは `on` で分かる
 * @param rates `mergeRates` で並べたもの
 */
export function rateOn(rates: readonly UsdRate[], on: CalendarDate): UsdRate | undefined {
  const found = latestRate(rates, on);
  return found && daysBetween(found.on, on) <= MAX_GAP ? found : undefined;
}

/** いまの円に直すのに使うレート。取れない日が続けば、最後に取れたもの。古さは `on` で分かる */
export function latestRate(rates: readonly UsdRate[], today: CalendarDate): UsdRate | undefined {
  let [low, high] = [0, rates.length];
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const rate = rates[middle];
    if (rate && rate.on <= today) low = middle + 1;
    else high = middle;
  }
  return rates[low - 1];
}
