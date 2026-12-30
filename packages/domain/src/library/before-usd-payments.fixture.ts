// v0.6.0 の money.ts と、currency.ts の `isKnownFormat`。公開済みの版が、ドルの支払いのある記録を読んだときに、
// 額を円として出さないことを確かめるためのもの。直さない
import { addMonths, type CalendarDate, calendarMonthsBetween } from './calendar-date.ts';
import { currencyOf, isDollar } from './currency.ts';
import { isPeriod } from './deadlines.ts';
import { historyOf, smallestOf } from './history.ts';
import {
  type HistoryEntry,
  MAX_PRICE,
  type NewerProduct,
  type Payment,
  type Product,
} from './product.ts';

const isKnownFormat = (product: Product | NewerProduct): product is Product =>
  product.format === (isDollar(product.asset) ? 2 : 1) && currencyOf(product.asset) !== undefined;

type AnyProduct = Product | NewerProduct;

/** 金額と、何か月ごとに払うか */
export interface Price {
  readonly amount: number;
  readonly every: number;
}
type AmountEntry = HistoryEntry & Price;

/** いま払っているもの */
export interface Paying extends Price {
  readonly payment: Payment;
  /** 月あたりの額。丸めていない */
  readonly monthly: number;
}

export interface AmountChange extends Price {
  /** 金額の記録の ID */
  readonly id: string;
  readonly on: CalendarDate;
  readonly previous: Price;
  /** 前との差。値下げなら負の数。周期も変わっていれば、比べられないので undefined */
  readonly difference: number | undefined;
}

/**
 * 続く支払いの、金額の記録。古い順。`paymentId`・`amount`・`every` がそろわないものは入れない。
 * 知らない `format` の記録は、額の単位 (通貨など) が分からないので、1 つもないものとする
 */
const amountsOf = (product: AnyProduct, paymentId: string): AmountEntry[] =>
  isKnownFormat(product)
    ? historyOf(product).filter(
        (entry): entry is AmountEntry =>
          entry.paymentId === paymentId &&
          Number.isInteger(entry.amount) &&
          Number(entry.amount) >= 0 &&
          Number(entry.amount) <= MAX_PRICE &&
          isPeriod(entry.every),
      )
    : [];

/** 手放したか、消した */
const isGone = ({ disposedOn, deletedAt }: AnyProduct): boolean =>
  disposedOn !== undefined || deletedAt !== undefined;
const isStopped = ({ stoppedOn }: Payment, today: CalendarDate): boolean =>
  stoppedOn !== undefined && stoppedOn <= today;

/** いまの金額。記録には持たず、今日までの新しいものから求める */
export function currentPrice(
  product: AnyProduct,
  paymentId: string,
  today: CalendarDate,
): Price | undefined {
  const latest = amountsOf(product, paymentId).findLast(({ on }) => on <= today);
  return latest && { amount: latest.amount, every: latest.every };
}

/** いまの金額の記録。まだ始まっていなければ、いちばん先に始まるもの。金額がなければ undefined */
export function currentPriceEntry(
  product: AnyProduct,
  paymentId: string,
  today: CalendarDate,
): (HistoryEntry & Price) | undefined {
  const amounts = amountsOf(product, paymentId);
  return amounts.findLast(({ on }) => on <= today) ?? amounts[0];
}

/** いま払っているもの。止めたもの・金額のないもの・手放したか消したものの分は入れない */
export function payingOf(product: AnyProduct, today: CalendarDate): Paying[] {
  if (isGone(product)) return [];
  return (product.payments ?? []).flatMap((payment) => {
    if (isStopped(payment, today)) return [];
    const price = currentPrice(product, payment.id, today);
    return price ? [{ payment, ...price, monthly: price.amount / price.every }] : [];
  });
}

/** 知らない `format` なので額が分からず、`payingOf` に入らない支払いの数。止めたものは数えない */
export const unknownPayments = (product: AnyProduct, today: CalendarDate): number =>
  isKnownFormat(product) || isGone(product)
    ? 0
    : (product.payments ?? []).filter((payment) => !isStopped(payment, today)).length;

/** 1 つの記録で、いま払っているものの合計 */
export interface PayingSum {
  /** 月あたりの額。円に丸めていない。同じ額どうしが、割り算の小さなずれで違う額にならないようにしてある */
  readonly monthly: number;
  /** 払う間隔が全部同じときの、その間隔の合計。違うものが混じっていれば undefined */
  readonly price: Price | undefined;
}

export function sumOf(paying: readonly Paying[]): PayingSum {
  const every = paying[0]?.every;
  return {
    monthly: withoutDrift(paying.reduce((sum, { monthly }) => sum + monthly, 0)),
    price:
      every !== undefined && paying.every((one) => one.every === every)
        ? { amount: paying.reduce((sum, { amount }) => sum + amount, 0), every }
        : undefined,
  };
}

/** 続く支払いの金額が 1 つでも入っている。止めたものや、これから始まるもの、額が分からないものも数える */
export const hasPrice = (product: AnyProduct): boolean =>
  (product.payments ?? []).some(
    ({ id }) => !isKnownFormat(product) || amountsOf(product, id).length > 0,
  );

/** 毎月あたりと 1 年あたりの合計 (円)。最後にだけ丸める */
export function totalsOf(
  products: readonly AnyProduct[],
  today: CalendarDate,
): { readonly monthly: number; readonly yearly: number } {
  const all = products.flatMap((product) => payingOf(product, today));
  const total = (months: number) =>
    toYen(all.reduce((sum, { amount, every }) => sum + (amount * months) / every, 0));
  return { monthly: total(1), yearly: total(12) };
}

/** 円に丸める。割り算の小さなずれで、ちょうど半分の額が切り捨てにならないようにする */
export const toYen = (value: number): number => Math.round(withoutDrift(value));

const withoutDrift = (value: number): number => Number(value.toFixed(6));

/** 金額か周期が変わった所。古い順 */
export function amountChanges(product: AnyProduct, paymentId: string): AmountChange[] {
  const amounts = amountsOf(product, paymentId);
  return amounts.flatMap(({ id, on, amount, every }, index) => {
    const before = amounts[index - 1];
    if (!before || (before.amount === amount && before.every === every)) return [];
    const difference = before.every === every ? amount - before.amount : undefined;
    const previous = { amount: before.amount, every: before.every };
    return [{ id, on, amount, every, previous, difference }];
  });
}

/** 払う日と、その日の金額 */
export interface PaymentDay extends Price {
  readonly on: CalendarDate;
}

/** 日付として読める、最後の日。続く支払いを、ここまでで止める */
const LAST_DAY = '2999-12-31' as CalendarDate;

/**
 * 払う日を、古い順に 1 つずつ。金額の記録ごとに、その日から `every` か月ごとに、次の記録か、止めた日か、
 * 手放した日の前まで。先の日も続くので、使う側で止める。同じ期限を 2 台が違う金額で更新していたら、
 * ID が小さいほうだけを数える
 * @param after これより後の日だけにする
 */
export function* paymentDays(
  product: AnyProduct,
  { id, stoppedOn }: Payment,
  after?: CalendarDate,
): Generator<PaymentDay, void> {
  const amounts = smallestOf(amountsOf(product, id), (entry) =>
    entry.deadlineId === undefined || entry.previousDueOn === undefined
      ? entry.id
      : `${entry.deadlineId} ${entry.previousDueOn}`,
  );
  const isWanted = (on: CalendarDate) => after === undefined || on > after;
  for (const [index, entry] of amounts.entries()) {
    const next = amounts[index + 1];
    // 次の記録までの日は、どれも `after` 以前
    if (next && !isWanted(next.on)) continue;
    const isPaid = (on: CalendarDate) =>
      on <= LAST_DAY &&
      (stoppedOn === undefined || on < stoppedOn) &&
      (product.disposedOn === undefined || on < product.disposedOn) &&
      (next === undefined || on < next.on);
    if (!isPaid(entry.on)) continue;
    const { amount, every } = entry;
    if (isWanted(entry.on)) yield { on: entry.on, amount, every };
    const start = nextCycle(entry);
    // `after` の月までの回は、たどらずに飛ばす
    const skipped = after ? Math.floor(calendarMonthsBetween(start, after) / every) : 0;
    for (let months = Math.max(1, skipped) * every; ; months += every) {
      const on = addMonths(start, months);
      if (!isPaid(on)) break;
      // 期限を過ぎてから更新したら、期限の日の分は、次の記録で払っている
      const isLate =
        next?.previousDueOn !== undefined &&
        on >= next.previousDueOn &&
        (months === every || addMonths(start, months - every) < next.previousDueOn);
      if (!isLate && isWanted(on)) yield { on, amount, every };
    }
  }
}

/** 払った額の目安 (円)。今日までの分を、すべて払ったとみなす */
export function paidEstimate(product: AnyProduct, payment: Payment, today: CalendarDate): number {
  let total = 0;
  for (const { on, amount } of paymentDays(product, payment)) {
    if (on > today) break;
    total += amount;
  }
  return total;
}

/** 期限より早く更新したら、次に払うのは、更新した日からではなく、前の期限から数えた日 */
const nextCycle = ({ on, previousDueOn, every }: AmountEntry): CalendarDate =>
  previousDueOn !== undefined && previousDueOn > on && previousDueOn <= addMonths(on, every)
    ? previousDueOn
    : on;
