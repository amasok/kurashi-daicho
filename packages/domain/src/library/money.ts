import { addMonths, type CalendarDate } from './calendar-date.ts';
import { isPeriod } from './deadlines.ts';
import { historyOf, smallestOf } from './history.ts';
import {
  type HistoryEntry,
  MAX_PRICE,
  type NewerProduct,
  type Payment,
  type PaymentItem,
  type Product,
} from './product.ts';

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

/** 続く支払いの、金額の記録。古い順。`paymentId`・`amount`・`every` がそろわないものは入れない */
const amountsOf = (product: AnyProduct, paymentId: string): AmountEntry[] =>
  historyOf(product).filter(
    (entry): entry is AmountEntry =>
      entry.paymentId === paymentId &&
      Number.isInteger(entry.amount) &&
      Number(entry.amount) >= 0 &&
      Number(entry.amount) <= MAX_PRICE &&
      isPeriod(entry.every),
  );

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
  if (product.disposedOn !== undefined || product.deletedAt !== undefined) return [];
  return (product.payments ?? []).flatMap((payment) => {
    if (payment.stoppedOn !== undefined && payment.stoppedOn <= today) return [];
    const price = currentPrice(product, payment.id, today);
    return price ? [{ payment, ...price, monthly: price.amount / price.every }] : [];
  });
}

/** 続く支払いの金額が 1 つでも入っている。止めたものや、これから始まるものも数える */
export const hasPrice = (product: AnyProduct): boolean =>
  (product.payments ?? []).some(({ id }) => amountsOf(product, id).length > 0);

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

/** 内訳の 1 つの金額。範囲を外れた値は、分からないものとする */
export const itemAmount = ({ amount }: PaymentItem): number | undefined =>
  Number.isInteger(amount) && Number(amount) >= 0 && Number(amount) <= MAX_PRICE
    ? amount
    : undefined;

/** 内訳の合計。1 つでも金額が分からないか、1 つもなければ undefined */
export function itemsTotal(items: readonly PaymentItem[] = []): number | undefined {
  if (items.length === 0) return undefined;
  return items.reduce<number | undefined>((total, item) => {
    const amount = itemAmount(item);
    return total === undefined || amount === undefined ? undefined : total + amount;
  }, 0);
}

/** 払う額から、内訳の合計を引いた額。足りなければ正、多ければ負の数。同じか、比べられなければ undefined */
export function itemsRest(items: Payment['items'], amount: number): number | undefined {
  const total = itemsTotal(items);
  return total === undefined || total === amount ? undefined : amount - total;
}

/** 円に丸める。割り算の小さなずれで、ちょうど半分の額が切り捨てにならないようにする */
export const toYen = (value: number): number => Math.round(Number(value.toFixed(6)));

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

/**
 * 払った額の目安 (円)。金額の記録ごとに、その日から `every` か月ごとに、次の記録か、止めた日か、
 * 手放した日か、今日まで払ったとみなす。止めた日と手放した日の分は数えない。同じ期限を 2 台が違う金額で更新していたら、ID が小さいほうだけを数える
 */
export function paidEstimate(
  product: AnyProduct,
  { id, stoppedOn }: Payment,
  today: CalendarDate,
): number {
  const amounts = smallestOf(amountsOf(product, id), (entry) =>
    entry.deadlineId === undefined || entry.previousDueOn === undefined
      ? entry.id
      : `${entry.deadlineId} ${entry.previousDueOn}`,
  );
  return amounts.reduce((total, entry, index) => {
    const next = amounts[index + 1];
    const isPaid = (on: CalendarDate) =>
      on <= today &&
      (stoppedOn === undefined || on < stoppedOn) &&
      (product.disposedOn === undefined || on < product.disposedOn) &&
      (next === undefined || on < next.on);
    if (!isPaid(entry.on)) return total;
    let count = 1;
    let isLate = false;
    const start = nextCycle(entry);
    for (let months = entry.every; ; months += entry.every) {
      const on = addMonths(start, months);
      if (!isPaid(on)) break;
      count += 1;
      isLate ||= next?.previousDueOn !== undefined && on >= next.previousDueOn;
    }
    // 期限を過ぎてから更新したら、期限の日の分は、次の記録で払っている
    return total + entry.amount * (isLate ? count - 1 : count);
  }, 0);
}

/** 期限より早く更新したら、次に払うのは、更新した日からではなく、前の期限から数えた日 */
const nextCycle = ({ on, previousDueOn, every }: AmountEntry): CalendarDate =>
  previousDueOn !== undefined && previousDueOn > on && previousDueOn <= addMonths(on, every)
    ? previousDueOn
    : on;
