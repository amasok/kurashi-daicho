import { dollarsInYen, isHolding, perOf, ratioOf, yenOf } from './asset.ts';
import { addMonths, type CalendarDate } from './calendar-date.ts';
import { isDollar } from './currency.ts';
import { afterTax, dividendsOf, holdDayOf, isDividendAmount } from './dividend.ts';
import { historiesIn, quantityOn } from './holding.ts';
import type { DividendRecord, Lot, NewerProduct, Product } from './product.ts';
import { countedSplits, splitPriceDay } from './stock-split.ts';

// 手取りの分からない「実際に入った額」を、1 株あたりの額と、もらえる日の株数から計算する (docs/assets.md の
// 「月ごとの棒」)

type AnyProduct = Product | NewerProduct;
type Paying = Pick<
  AnyProduct,
  'kind' | 'asset' | 'lots' | 'trades' | 'tradeSums' | 'stockSplits' | 'dividends'
>;

const yearOf = (date: CalendarDate): number => Number(date.slice(0, 4));
const monthOf = (date: CalendarDate): number => Number(date.slice(5, 7));

/** もらえる日が決まってから入るまでの、長めに見た月数 */
const PAID_WITHIN = 4;

/**
 * その配当の「いつまで持つか」。同じ月の予定から、なければ前後 1 か月の予定から取る
 * @returns 入った日より前で、いちばん近い日。予定にない配当か、日付が入っていないか、離れすぎていれば undefined。
 * 日付は年によって数日動くので、入った日を過ぎることがある。そのとき、1 年前の日にはしない
 */
function heldUntil(product: Paying, on: CalendarDate): CalendarDate | undefined {
  const plansWithin = (months: number) =>
    dividendsOf(product).filter(({ month }) => {
      const apart = Math.abs(month - monthOf(on));
      return Math.min(apart, 12 - apart) === months;
    });
  const same = plansWithin(0);
  const least = addMonths(on, -PAID_WITHIN);
  return (same.length > 0 ? same : plansWithin(1))
    .flatMap(({ holdUntil }): CalendarDate[] => {
      const day = holdDayOf(holdUntil);
      if (!day) return [];
      const at = addMonths(day, (yearOf(on) - yearOf(day)) * 12);
      return [at <= on ? at : addMonths(day, (yearOf(on) - 1 - yearOf(day)) * 12)];
    })
    .filter((at) => at >= least)
    .sort()
    .at(-1);
}

/** その日に入る配当を、もらえたか。株数が分からなければ、もらえたとみなす */
export function wasEntitled(product: Paying, lot: Lot, on: CalendarDate): boolean {
  return quantityOn(product, lot, heldUntil(product, on) ?? on) !== 0;
}

/**
 * 株数を数える日。「いつまで持つか」が分からなければ、入った日で代える。ただし、少し前に株式分割があれば、1 株
 * あたりの額が分割の前のものか後のものか決められないので、代えない
 */
function countedOn(product: Paying, on: CalendarDate): CalendarDate | undefined {
  const until = heldUntil(product, on);
  if (until) return until;
  const from = addMonths(on, -PAID_WITHIN);
  const isUnsure = countedSplits(product).some((split) => {
    const day = splitPriceDay(product, split);
    return split.done === true && from <= day && day <= on;
  });
  return isUnsure ? undefined : on;
}

/**
 * 記録 1 件の、持ち分ごとの税引き後の目安 (円)。税と端数は、予定 (`lotDividend`) と同じ
 * @param usdSen ドル建てを円にする、入った日の 1 ドルの銭
 * @param historyOf 同じ銘柄の記録をいくつも計算するときは、1 つを使い回す
 * @returns `product.lots` と同じ並び。その日の株数を記録から戻せないか、円に直せない持ち分は undefined で、まだ
 * 持っていなかった持ち分は 0
 */
export function paidByLot(
  product: Paying,
  { on, amount }: Pick<DividendRecord, 'on' | 'amount'>,
  usdSen?: number,
  historyOf = historiesIn(product),
): (number | undefined)[] {
  const { asset, lots = [] } = product;
  const per = perOf(asset);
  const day = countedOn(product, on);
  if (day === undefined || !isDividendAmount(amount) || !isHolding(per)) {
    return lots.map(() => undefined);
  }
  return lots.map((lot) => {
    const quantity = quantityOn(product, lot, day, historyOf);
    if (quantity === undefined || quantity === 0) return quantity;
    const gross = isDollar(asset)
      ? dollarsInYen(ratioOf([amount, quantity], [per]), usdSen)
      : yenOf([amount, quantity], [per]);
    return gross === undefined ? undefined : afterTax(gross, asset, lot);
  });
}
