import {
  addDays,
  addMonths,
  type AmountChange,
  amountChanges,
  type CalendarDate,
  careLogOf,
  comingDividends,
  currentPriceEntry,
  dateInJapan,
  deadlinesOf,
  historyOf,
  inYen,
  isInUsd,
  isKnownFormat,
  noticeDaysOf,
  type Payment,
  type PaymentDay,
  paymentDays,
  type Price,
  shownCare,
  shownDeadlines,
  toCents,
  toYen,
} from '@torisetsu/domain/library';
import { nextRound } from '@torisetsu/domain/reminder';
import { comingRound, dueRound } from '../../reminder/index.ts';
import { isInDollars } from './assets.ts';
import { hasCare } from './care-input.ts';
import { dividendYear, type PaidDividend, plannedIn, yenOf } from './dividend-year.ts';
import type { DividendRow } from './dividends.ts';
import { isTodo } from './lists.ts';
import { type DoneRounds, isTo, keyOf, signalOf } from './reminders.ts';
import { isDeleted, isInUse, type ProductEntry } from './state.ts';

// 「今月のまとめ」(docs/design.md の「今月のまとめ」)。どの額と日も、ほかの画面と同じ計算から取り、1 か月分だけを選ぶ

/** 前と先に、何か月まで移れるか */
const AROUND = 12;

export interface Month {
  readonly first: CalendarDate;
  readonly last: CalendarDate;
  /** 今月から見て */
  readonly when: 'past' | 'now' | 'future';
  /** 移れる月。`2027-02` の形。今月なら `now`、もう移れなければ undefined */
  readonly before: string | undefined;
  readonly after: string | undefined;
}

/** @param asked `2027-02` の形。なければ今月。移れる範囲の外なら、今月にする */
export function monthOf(asked: string | undefined, today: CalendarDate): Month {
  const startOf = (month: string) => `${month.slice(0, 7)}-01` as CalendarDate;
  const now = startOf(today);
  const [least, most] = [addMonths(now, -AROUND), addMonths(now, AROUND)];
  const wanted = startOf(asked ?? now);
  const first = wanted < least || wanted > most ? now : wanted;
  const near = (months: number) => {
    const found = addMonths(first, months);
    if (found < least || found > most) return undefined;
    return found === now ? 'now' : found.slice(0, 7);
  };
  return {
    ...{ first, last: addDays(addMonths(first, 1), -1) },
    when: first < now ? 'past' : first > now ? 'future' : 'now',
    ...{ before: near(-1), after: near(1) },
  };
}

const isIn = ({ first, last }: Month, on: CalendarDate): boolean => on >= first && on <= last;

const COLLATOR = new Intl.Collator('ja');
const nameOf = ({ product }: ProductEntry): string => product.nickname ?? product.name;
/** 日付の順。同じ日なら名前の順 */
const byDay = (
  a: { readonly entry: ProductEntry; readonly on: CalendarDate },
  b: { readonly entry: ProductEntry; readonly on: CalendarDate },
): number =>
  a.on < b.on ? -1 : a.on > b.on ? 1 : COLLATOR.compare(nameOf(a.entry), nameOf(b.entry));

/** `on` の日に、まだ払っているか。やめた日の分は払わない */
const isPaying = ({ product }: ProductEntry, { stoppedOn }: Payment, on: CalendarDate): boolean =>
  (stoppedOn === undefined || on < stoppedOn) &&
  (product.disposedOn === undefined || on < product.disposedOn);

interface PaymentOf {
  readonly entry: ProductEntry;
  readonly payment: Payment;
}
const paymentsOf = (entries: readonly ProductEntry[]): PaymentOf[] =>
  entries
    .filter((entry) => !isDeleted(entry) && !isTodo(entry))
    .flatMap((entry) => (entry.product.payments ?? []).map((payment) => ({ entry, payment })));

export interface MonthPayment extends PaymentOf, PaymentDay {
  /** 円にした額。丸めていない。レートが分からないドルなら undefined */
  readonly yen: number | undefined;
}
interface PaymentList {
  readonly rows: readonly MonthPayment[];
  /** 円。1 つでも円にできないドルがあれば undefined */
  readonly total: number | undefined;
}
export interface MonthPayments {
  readonly all: PaymentList;
  /** 昨日までの分 */
  readonly past: PaymentList;
  /** 今日からの分 */
  readonly coming: PaymentList;
  /** 額か、払う日が分からず、どこにも入れていない支払い */
  readonly unknown: readonly PaymentOf[];
}

/** @param usdSen いまの、1 ドルの銭。読めていなければ渡さない */
export function monthPayments(
  entries: readonly ProductEntry[],
  month: Month,
  today: CalendarDate,
  usdSen?: number,
): MonthPayments {
  const payments = paymentsOf(entries);
  const rows: MonthPayment[] = [];
  for (const { entry, payment } of payments) {
    for (const day of paymentDays(entry.product, payment, addDays(month.first, -1))) {
      if (day.on > month.last) break;
      rows.push({ entry, payment, ...day, yen: inYen(day.amount, day, usdSen) });
    }
  }
  rows.sort(byDay);
  const listOf = (found: readonly MonthPayment[]): PaymentList => {
    const known = found.flatMap(({ yen }) => (yen === undefined ? [] : [yen]));
    const isWhole = known.length === found.length;
    return {
      rows: found,
      total: isWhole ? toYen(known.reduce((sum, yen) => sum + yen, 0)) : undefined,
    };
  };
  return {
    all: listOf(rows),
    past: listOf(rows.filter(({ on }) => on < today)),
    coming: listOf(rows.filter(({ on }) => on >= today)),
    unknown: payments.filter(
      ({ entry, payment }) =>
        isPaying(entry, payment, month.first) &&
        (!isKnownFormat(entry.product) ||
          currentPriceEntry(entry.product, payment.id, month.last) === undefined),
    ),
  };
}

export interface MonthChange extends PaymentOf, AmountChange {
  /**
   * 1 年あたりの差。通貨が替わっていれば、いまのレートの円。レートが分からなければ undefined。
   * 途中で丸めないように、前といまの 1 年分の差を、最後に丸める
   */
  readonly yearly: Pick<Price, 'amount' | 'currency'> | undefined;
}

/** その月に額が変わった支払い。やめた後のものは入れない */
export const monthChanges = (
  entries: readonly ProductEntry[],
  month: Month,
  usdSen?: number,
): MonthChange[] =>
  paymentsOf(entries)
    .flatMap(({ entry, payment }) =>
      amountChanges(entry.product, payment.id)
        .filter(({ on }) => isIn(month, on) && isPaying(entry, payment, on))
        .map((change) => ({
          ...{ entry, payment, ...change },
          yearly: yearlyDifference(change.previous, change, usdSen),
        })),
    )
    .sort(byDay);

function yearlyDifference(before: Price, after: Price, usdSen: number | undefined) {
  const yearOf = ({ amount, every }: Price) => (amount * 12) / every;
  if (isInUsd(before) && isInUsd(after)) {
    return { amount: toCents(yearOf(after) - yearOf(before)), currency: 'usd' as const };
  }
  const [from, to] = [before, after].map((price) => inYen(yearOf(price), price, usdSen));
  return from === undefined || to === undefined ? undefined : { amount: toYen(to - from) };
}

export interface MonthDividends {
  /** 「配当の予定」の「月ごと」の、同じ月の数 */
  readonly paid: number;
  readonly planned: number;
  /** `paid` に、計算したか分けた目安が入っている */
  readonly isAbout: boolean;
  /** 入った分。額の分からないものも入る。古い順 */
  readonly paidRows: readonly PaidDividend[];
  /** 見込み。銘柄ごと。名前の順 */
  readonly plannedRows: readonly { readonly entry: ProductEntry; readonly yen: number }[];
  /** 円に直せず、見込みに入っていない、ドル建ての予定がある */
  readonly lacksDollars: boolean;
}

/** @param rows,paid 「配当の予定」と同じ人と条件でしぼったもの */
export function monthDividends(
  rows: readonly DividendRow[],
  paid: readonly PaidDividend[],
  { first, when }: Month,
  today: CalendarDate,
): MonthDividends {
  const [year, month] = [Number(first.slice(0, 4)), Number(first.slice(5, 7))];
  const found = dividendYear(rows, paid, year, today, false);
  const sums = found.months[month - 1];
  const planned = new Map<ProductEntry, number>();
  for (const row of found.isPlanned ? rows : []) {
    for (const each of plannedIn(row, year, today)) {
      if (each.month === month) {
        planned.set(each.entry, (planned.get(each.entry) ?? 0) + each.net);
      }
    }
  }
  return {
    ...{ paid: sums?.paid ?? 0, planned: sums?.planned ?? 0, isAbout: sums?.isAbout ?? false },
    paidRows: paid.filter(({ on }) => on.slice(0, 7) === first.slice(0, 7)).sort(byDay),
    lacksDollars:
      when !== 'past' &&
      rows.some(
        ({ entry, lots }) =>
          lots.length === 0 &&
          isInDollars(entry) &&
          comingDividends(entry.product, today).some((each) => each.month === month),
      ),
    plannedRows: [...planned]
      .map(([entry, yen]) => ({ entry, yen }))
      .sort((a, b) => COLLATOR.compare(nameOf(a.entry), nameOf(b.entry))),
  };
}

/** 額を、確かな記録から取ったか */
export const isExact = ({ found }: PaidDividend): boolean =>
  'way' in found && found.way === 'received';
export { yenOf };

/** その月に来る、期限か、メンテか、リマインダー */
export interface MonthTask {
  readonly entry: ProductEntry;
  readonly id: string;
  /** 期限かメンテの名前。リマインダーは、記録の名前だけなので undefined */
  readonly name: string | undefined;
  readonly on: CalendarDate;
  /**
   * - `due`: 期限の日
   * - `renewed`: 来た期限を、`doneOn` に更新した
   * - `care`: メンテの目安の日
   * - `cared`: メンテをやった日
   * - `reminder`: リマインダー
   */
  readonly what: 'due' | 'renewed' | 'care' | 'cared' | 'reminder';
  readonly doneOn?: CalendarDate;
  /** リマインダーの、その月の残りの回 */
  readonly more?: number;
}

/** リマインダーを選ぶのに使うもの。使えなければ undefined */
export interface ReminderChoice {
  readonly accountId: string;
  readonly done: DoneRounds;
  readonly now: number;
}

/**
 * 今月からは、期限の画面と同じ決まりで選ぶ (先の月は、その月の 1 日に見えるもの)。過ぎた月は、記録に日付が
 * 残っているものだけにし、いまの予定からさかのぼって計算したものは入れない
 */
export function monthTasks(
  entries: readonly ProductEntry[],
  month: Month,
  today: CalendarDate,
  reminders: ReminderChoice | undefined,
): MonthTask[] {
  return entries
    .filter((entry) => !isDeleted(entry))
    .flatMap((entry) => [
      ...(month.when === 'past' ? recorded(entry, month) : coming(entry, month, today)),
      ...(reminders ? remindersIn(entry, month, reminders) : []),
    ])
    .sort(byDay);
}

function coming(entry: ProductEntry, month: Month, today: CalendarDate): MonthTask[] {
  const { product } = entry;
  const seenOn = month.first > today ? month.first : today;
  return [
    ...shownDeadlines(product, seenOn).map(({ id, name, dueOn }): MonthTask => ({
      entry,
      id,
      name,
      on: dueOn,
      what: 'due',
    })),
    // 目安は、いまの走り方と記録から出すので、いつも今日から見る
    ...shownCare(product, today).flatMap(({ task: { id, name }, outlook }): MonthTask[] =>
      'dueOn' in outlook ? [{ entry, id, name, on: outlook.dueOn, what: 'care' }] : [],
    ),
  ].filter(({ on }) => isIn(month, on));
}

function recorded(entry: ProductEntry, month: Month): MonthTask[] {
  const { product } = entry;
  const { deadlines = [], care = [], disposedOn } = product;
  const renewed = new Map<string, MonthTask>();
  for (const { deadlineId, previousDueOn, on } of historyOf(product)) {
    if (deadlineId === undefined || previousDueOn === undefined || renewed.has(deadlineId))
      continue;
    if (!isIn(month, previousDueOn)) continue;
    // 早めに更新して、その期限が来る前に手放した
    if (disposedOn !== undefined && previousDueOn > disposedOn) continue;
    const name = deadlines.find(({ id }) => id === deadlineId)?.name ?? '期限';
    const id = `renewed ${deadlineId}`;
    renewed.set(deadlineId, {
      ...{ entry, id, name, on: previousDueOn, what: 'renewed', doneOn: on },
    });
  }
  return [
    ...renewed.values(),
    ...deadlinesOf(product)
      .filter(
        (deadline) =>
          // 「いつまで持つか」は、毎年の目安で、その年に来た記録ではない
          deadline.item !== 'dividend' &&
          isIn(month, deadline.dueOn) &&
          (disposedOn === undefined || deadline.dueOn <= disposedOn) &&
          (deadline.action !== 'auto' || noticeDaysOf(product, deadline).length > 0),
      )
      .map(({ id, name, dueOn }): MonthTask => ({ entry, id, name, on: dueOn, what: 'due' })),
    ...(hasCare(product) ? careLogOf(product) : [])
      .filter(({ on }) => isIn(month, on))
      .map(({ id, taskId, on }): MonthTask => {
        const name = care.find((task) => task.id === taskId)?.name ?? 'メンテ';
        return { entry, id, name, on, what: 'cared' };
      }),
  ];
}

/** 自分あてのもの。1 つの記録は、何回あっても 1 行にする */
function remindersIn(
  entry: ProductEntry,
  month: Month,
  { accountId, done, now }: ReminderChoice,
): MonthTask[] {
  const signal = isInUse(entry) ? signalOf(entry) : undefined;
  if (!signal || !isTo(signal, accountId)) return [];
  const isInMonth = (round: number | undefined): round is number =>
    round !== undefined && isIn(month, dateInJapan(round));
  const start = Date.parse(`${month.first}T00:00:00+09:00`) - 1;
  const rounds: number[] = [];
  if (month.when === 'past') {
    // 繰り返すものは、そのときも同じ予定だったかが分からない
    const round = signal.repeat === 'once' ? nextRound(signal, start) : undefined;
    if (isInMonth(round)) rounds.push(round);
  } else {
    const through = done[keyOf(entry)] ?? null;
    const due = dueRound(signal, through, now);
    if (isInMonth(due)) rounds.push(due);
    let round = comingRound(signal, through, Math.max(now, start));
    while (isInMonth(round)) {
      rounds.push(round);
      round = nextRound(signal, round);
    }
  }
  const [next] = rounds;
  if (next === undefined) return [];
  return [
    {
      ...{ entry, id: 'reminder', name: undefined, on: dateInJapan(next), what: 'reminder' },
      more: rounds.length - 1,
    },
  ];
}
