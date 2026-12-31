import { dollarsInYen, isHolding, isMmf, perOf, ratioOf, yenOf } from './asset.ts';
import { bondOf } from './bond.ts';
import { addDays, addMonths, type CalendarDate } from './calendar-date.ts';
import { isDollar } from './currency.ts';
import { afterTax, dividendsOf, holdDayOf, isDividendAmount } from './dividend.ts';
import { historiesIn, quantityOn } from './holding.ts';
import type { Asset, Dividend, DividendRecord, Lot, NewerProduct, Product } from './product.ts';
import { countedSplits, type Ratio, splitPriceDay } from './stock-split.ts';

// 手取りの分からない「実際に入った額」と、記録のない予定を、1 株あたりの額と、もらえる日の株数から計算する
// (docs/assets.md の「月ごとの棒」)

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
 * 予定 1 つの「いつまで持つか」
 * @param on 入った日
 * @returns 入った日より前で、いちばん近い日。日付が入っていないか、離れすぎていれば undefined。日付は年によって
 * 数日動くので、入った日を過ぎることがある。そのとき、1 年前の日にはしない
 */
function holdDayBefore(
  { holdUntil }: Pick<Dividend, 'holdUntil'>,
  on: CalendarDate,
): CalendarDate | undefined {
  const day = holdDayOf(holdUntil);
  if (!day) return undefined;
  const at = addMonths(day, (yearOf(on) - yearOf(day)) * 12);
  const last = at <= on ? at : addMonths(day, (yearOf(on) - 1 - yearOf(day)) * 12);
  return last >= addMonths(on, -PAID_WITHIN) ? last : undefined;
}

/** 記録 1 件の「いつまで持つか」。同じ月の予定から、なければ前後 1 か月の予定から取る */
function heldUntil(product: Paying, on: CalendarDate): CalendarDate | undefined {
  const plansWithin = (months: number) =>
    dividendsOf(product).filter(({ month }) => {
      const apart = Math.abs(month - monthOf(on));
      return Math.min(apart, 12 - apart) === months;
    });
  const same = plansWithin(0);
  return (same.length > 0 ? same : plansWithin(1))
    .flatMap((plan) => holdDayBefore(plan, on) ?? [])
    .sort()
    .at(-1);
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
 * @returns `product.lots` と同じ並び。MMF は、口座 1 つの分だけ。その日の株数を記録から戻せないか、円に直せない持ち分は undefined で、まだ
 * 持っていなかった持ち分は 0
 */
export function paidByLot(
  product: Paying,
  { on, amount }: Pick<DividendRecord, 'on' | 'amount'>,
  usdSen?: number,
  historyOf = historiesIn(product),
): (number | undefined)[] {
  const { asset } = product;
  // 記録の額は、1 口あたりではなく合計
  if (isMmf(asset))
    return [isDividendAmount(amount) ? netInYen(asset, [amount], [], usdSen, {}) : undefined];
  const day = countedOn(product, on);
  return netsOn(product, day, { amount, ratios: [] }, usdSen, historyOf);
}

/**
 * 記録のない予定 1 回の、持ち分ごとの税引き後の目安 (円)。もらえる日に持っていた株数で計算する
 * @param on 入る月の終わりの日。「いつまで持つか」が分からなければ、この日の株数で数える。債券は、利子の
 * 日の前の日で数える
 * @param usdSen ドル建てを円にする、1 ドルの銭
 * @returns `paidByLot` と同じ
 */
export function plannedByLot(
  product: Paying & Pick<AnyProduct, 'disposedOn'>,
  plan: Dividend,
  on: CalendarDate,
  usdSen?: number,
  historyOf = historiesIn(product),
): (number | undefined)[] {
  const day = holdDayBefore(plan, on) ?? beforeInterest(product, on) ?? on;
  const { disposedOn, lots = [] } = product;
  if (disposedOn !== undefined && disposedOn <= day) return lots.map(() => 0);
  return netsOn(product, day, amountOn(product, plan, day), usdSen, historyOf);
}

/** 債券の、その月の利子の日の前の日。利子の日は満期と同じ日なので、満期の日に返ってきた分も入り、その日に買った分は入らない */
function beforeInterest({ asset }: Paying, on: CalendarDate): CalendarDate | undefined {
  const maturesOn = bondOf(asset)?.maturesOn;
  if (maturesOn === undefined) return undefined;
  const months = (yearOf(on) - yearOf(maturesOn)) * 12 + monthOf(on) - monthOf(maturesOn);
  return addDays(addMonths(maturesOn, months), -1);
}

/** 1 株あたりの額。`ratios` を掛けて割ると、数える日の 1 株あたりになる */
interface UnitAmount {
  readonly amount: number;
  readonly ratios: readonly Ratio[];
}

/** 予定の額は、当てた株式分割の後のものに直してあるので、数える日の株数に合わせて、分割の前の額に戻す */
function amountOn(product: Paying, { id, amount }: Dividend, day: CalendarDate): UnitAmount {
  const splits = countedSplits(product)
    .filter((split) => split.done === true && splitPriceDay(product, split) > day)
    .sort((a, b) => (a.on < b.on ? 1 : -1));
  let before = amount;
  const ratios: Ratio[] = [];
  for (const { from, to, dividends = [] } of splits) {
    const change = dividends.find((each) => each.id === id);
    // 直したときの額が残っていれば、丸める前の額が分かる
    if (ratios.length === 0 && change?.after === before) before = change.before;
    else ratios.push({ top: to, bottom: from });
  }
  return { amount: before, ratios };
}

/** その日に持っていた数の分を、持ち分ごとに円にして、税を引く */
function netsOn(
  product: Paying,
  day: CalendarDate | undefined,
  { amount, ratios }: UnitAmount,
  usdSen: number | undefined,
  historyOf: ReturnType<typeof historiesIn>,
): (number | undefined)[] {
  const { asset, lots = [] } = product;
  const per = perOf(asset);
  if (day === undefined || !isDividendAmount(amount) || !isHolding(per)) {
    return lots.map(() => undefined);
  }
  return lots.map((lot) => {
    const quantity = quantityOn(product, lot, day, historyOf);
    if (quantity === undefined || quantity === 0) return quantity;
    const factors = [amount, quantity, ...ratios.map(({ top }) => top)];
    const divisors = [per, ...ratios.map(({ bottom }) => bottom)];
    return netInYen(asset, factors, divisors, usdSen, lot);
  });
}

/** 掛けて割って円にし、税を引く */
function netInYen(
  asset: Asset | undefined,
  factors: readonly number[],
  divisors: readonly number[],
  usdSen: number | undefined,
  lot: Pick<Lot, 'wrapper'>,
): number | undefined {
  const gross = isDollar(asset)
    ? dollarsInYen(ratioOf(factors, divisors), usdSen)
    : yenOf(factors, divisors);
  return gross === undefined ? undefined : afterTax(gross, asset, lot);
}
