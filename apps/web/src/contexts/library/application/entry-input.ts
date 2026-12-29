import {
  actionOf,
  type CalendarDate,
  currentPrice,
  type Deadline,
  type DeadlineAction,
  type Disposal,
  type DisposalWay,
  type HistoryEntry,
  initialMonths,
  isKnownAction,
  isPeriod,
  type Kind,
  kindOf,
  MAX_PAYMENT_ITEM_NAME_LENGTH,
  MAX_PAYMENT_ITEMS,
  MAX_PRICE,
  MAX_SHORT_NOTE_LENGTH,
  MAX_TEXT_LENGTH,
  type NewerProduct,
  nextDueOn,
  noticeDaysOf,
  parseCalendarDate,
  type Payment,
  type PaymentItem,
  type Price,
  type Product,
  type Renewal,
  without,
} from '@torisetsu/domain/library';
import { parsePrice } from './price.ts';
import { isDateOrBlank } from './product-input.ts';

// 期限・支払い・更新と金額の記録の入力。空の欄は、項目ごと外す。空のまま入れると、記録ごと読めなくなる

type AnyProduct = Product | NewerProduct;

/** 期限の入力 */
export interface DeadlineInput {
  readonly name: string;
  readonly action: DeadlineAction;
  readonly dueOn: string;
  /** null なら、決めない。undefined なら、名前と種類に合わせる */
  readonly months: number | null | undefined;
  /** undefined なら、初めの値に任せる */
  readonly notice: readonly number[] | undefined;
}

export const blankDeadline = (kind: Kind): DeadlineInput => ({
  name: '',
  action: kind === 'contract' ? 'auto' : 'renew',
  dueOn: '',
  months: undefined,
  notice: undefined,
});

/** 自動で続くものは、記録にある元の日ではなく、次の日を見せる */
export const deadlineInput = (deadline: Deadline, today: CalendarDate): DeadlineInput => ({
  name: deadline.name,
  action: actionOf(deadline),
  dueOn: nextDueOn(deadline, today),
  months: isPeriod(deadline.months) ? deadline.months : null,
  notice: deadline.notice,
});

/** 次までの長さ。終わるだけのものと、決めないものは undefined */
export function monthsOf(
  { action, months, name }: Pick<DeadlineInput, 'action' | 'months' | 'name'>,
  kind: Kind,
): number | undefined {
  if (action === 'end') return undefined;
  return months === undefined ? initialMonths(kind, name) : (months ?? undefined);
}

/** 決まりに合わない、はじめの欄 */
/** @param before 直す前の名前。前から入っている長いものは、断らずに残す */
export function deadlineMistake(
  input: DeadlineInput,
  kind: Kind,
  before?: string,
): 'name' | 'dueOn' | 'months' | null {
  if (!isName(input.name, before)) return 'name';
  if (!parseCalendarDate(input.dueOn)) return 'dueOn';
  // 長さがなければ、次へ進められない
  return input.action === 'auto' && monthsOf(input, kind) === undefined ? 'months' : null;
}

/**
 * @param seen 直す前のもの。足すときは null
 * @returns 決まりに合わなければ null
 */
export function toDeadline(
  id: string,
  input: DeadlineInput,
  seen: Deadline | null,
  { product, today }: { readonly product: AnyProduct; readonly today: CalendarDate },
): Deadline | null {
  const kind = kindOf(product);
  const entered = parseCalendarDate(input.dueOn);
  if (deadlineMistake(input, kind, seen?.name) !== null || !entered) return null;
  const months = monthsOf(input, kind);
  const before = seen && deadlineInput(seen, today);
  const isUntouched = before?.action === input.action && before.months === input.months;
  // 日付も長さも直していなければ、元の日のままにする。1 月 31 日から毎月のものが、28 日からに変わるため
  const dueOn = isUntouched && before.dueOn === entered ? seen?.dueOn : entered;
  // 知らない動きは「終わるだけ」と見せている。直していなければ、値を残す
  const isKept = seen && !isKnownAction(seen.action) && isUntouched;
  const length = isKept ? seen.months : months;
  const deadline = {
    id,
    name: input.name.trim(),
    action: isKept ? seen.action : input.action,
    dueOn: dueOn ?? entered,
    ...(length !== undefined && { months: length }),
  };
  const notice = noticeToKeep(product, deadline, input.notice);
  return { ...deadline, ...(notice && { notice }) };
}

/** 初めの値と同じなら、記録に入れない。後で名前や動きを直したときに、初めの値も付いてくるように */
export function noticeToKeep(
  product: AnyProduct,
  { name, action, months }: Pick<Deadline, 'name' | 'action' | 'months'>,
  chosen: readonly number[] | undefined,
): readonly number[] | undefined {
  if (!chosen) return undefined;
  const initial = noticeDaysOf(product, { name, action, ...(months !== undefined && { months }) });
  const days = [...new Set(chosen)].sort((a, b) => b - a);
  return days.length === initial.length && days.every((day, index) => day === initial[index])
    ? undefined
    : days;
}

/** 内訳の 1 行の入力 */
export interface PaymentItemInput {
  readonly id: string;
  readonly name: string;
  readonly amount: string;
}

/** 支払いの入力 */
export interface PaymentInput {
  readonly name: string;
  /** 一緒に払う期限の ID。なければ空 */
  readonly deadlineId: string;
  readonly stoppedOn: string;
  /** 名前も金額も空の行は、ないものとする */
  readonly items: readonly PaymentItemInput[];
}

/** 金額の入力 */
export interface PriceInput {
  readonly amount: string;
  readonly every: number;
  /** いつからか */
  readonly on: string;
}

export const paymentInput = (payment?: Payment): PaymentInput => ({
  name: payment?.name ?? '',
  deadlineId: payment?.deadlineId ?? '',
  stoppedOn: payment?.stoppedOn ?? '',
  items: (payment?.items ?? []).map(({ id, name, amount }) => ({
    ...{ id, name },
    amount: amount === undefined ? '' : String(amount),
  })),
});

const enteredRows = (rows: readonly PaymentItemInput[]) =>
  rows.filter(({ name, amount }) => name.trim() !== '' || amount.trim() !== '');

/** 内訳の 1 行の欄の名前。間違いのある欄を指すのに使う */
export const itemField = (part: 'name' | 'amount', id: string) => `item-${part}:${id}` as const;

/** 範囲を外れて入っていた金額も、触っていなければ残す */
const isKeptAmount = (text: string, seen: PaymentItem | undefined): boolean =>
  seen?.amount !== undefined && text === String(seen.amount);

/** @param before 直す前の内訳。前から入っている長い名前と、範囲の外の金額は、断らずに残す */
function itemMistake(
  rows: readonly PaymentItemInput[],
  before: readonly PaymentItem[] = [],
): ReturnType<typeof itemField> | null {
  for (const { id, name, amount } of enteredRows(rows)) {
    const seen = before.find((item) => item.id === id);
    if (!isName(name, seen?.name, MAX_PAYMENT_ITEM_NAME_LENGTH)) return itemField('name', id);
    const isAmount = amount.trim() === '' || parsePrice(amount) !== undefined;
    if (!isAmount && !isKeptAmount(amount, seen)) return itemField('amount', id);
  }
  return null;
}

/** 入力の途中の、内訳の合計。金額の欄に入れられないか、1 つでも金額が分からなければ undefined */
export function enteredTotal(rows: readonly PaymentItemInput[]): number | undefined {
  const amounts = enteredRows(rows).map(({ amount }) => parsePrice(amount));
  if (amounts.length === 0) return undefined;
  const total = amounts.reduce<number>((sum, amount) => sum + (amount ?? NaN), 0);
  return total <= MAX_PRICE ? total : undefined;
}

/** @param before 直す前の支払い。足すときは渡さない */
export function paymentMistake(
  { name, stoppedOn, items }: PaymentInput,
  before?: Payment,
): 'name' | 'stoppedOn' | ReturnType<typeof itemField> | null {
  if (!isName(name, before?.name)) return 'name';
  return itemMistake(items, before?.items) ?? (isDateOrBlank(stoppedOn) ? null : 'stoppedOn');
}

/** @param before 直す前の支払い。内訳の、知らない項目を残すのに使う */
export function toPayment(id: string, input: PaymentInput, before?: Payment): Payment | null {
  if (paymentMistake(input, before) !== null) return null;
  const stoppedOn = parseCalendarDate(input.stoppedOn);
  const { items: seen = [] } = before ?? {};
  const items = enteredRows(input.items).map((row): PaymentItem => {
    const found = seen.find((item) => item.id === row.id);
    const amount = isKeptAmount(row.amount, found) ? found?.amount : parsePrice(row.amount);
    return {
      ...(found && without(found, ['amount'])),
      ...{ id: row.id, name: row.name.trim() },
      ...(amount !== undefined && { amount }),
    };
  });
  // 前から上限を超えていても、直すことはできる
  if (items.length > Math.max(MAX_PAYMENT_ITEMS, seen.length)) return null;
  return {
    id,
    name: input.name.trim(),
    ...(input.deadlineId !== '' && { deadlineId: input.deadlineId }),
    ...(stoppedOn && { stoppedOn }),
    ...(items.length > 0 && { items }),
  };
}

export function priceMistake({ amount, on }: PriceInput): 'amount' | 'on' | null {
  if (parsePrice(amount) === undefined) return 'amount';
  return parseCalendarDate(on) ? null : 'on';
}

/** 続く支払いの、金額の記録 */
export function toPriceEntry(
  id: string,
  paymentId: string,
  { amount: text, every, on: date }: PriceInput,
): HistoryEntry | null {
  const [amount, on] = [parsePrice(text), parseCalendarDate(date)];
  return amount !== undefined && on && isPeriod(every)
    ? { id, on, paymentId, amount, every }
    : null;
}

export interface LinkedPayment {
  readonly payment: Payment;
  readonly price: Price;
}

/** 更新と一緒に払うもの。いま払っている、はじめの 1 つ */
export function renewalPayment(
  product: AnyProduct,
  deadlineId: string,
  today: CalendarDate,
): LinkedPayment | undefined {
  for (const payment of product.payments ?? []) {
    if (payment.deadlineId !== deadlineId) continue;
    if (payment.stoppedOn !== undefined && payment.stoppedOn <= today) continue;
    const price = currentPrice(product, payment.id, today);
    if (price) return { payment, price };
  }
  return undefined;
}

/** 「更新した」と、更新と金額の記録の入力 */
export interface HistoryInput {
  readonly on: string;
  readonly amount: string;
  readonly note: string;
}
export interface RenewalInput extends HistoryInput {
  readonly dueOn: string;
}

/** @param seen 直す前の記録。足すときは渡さない */
export function historyMistake(
  { on, amount, note }: HistoryInput,
  seen?: HistoryEntry,
): 'on' | 'amount' | 'note' | null {
  if (!parseCalendarDate(on)) return 'on';
  // 金額だけの記録は、金額を空にすると、何の記録でもなくなる
  const isPrice = seen !== undefined && isPriceOnly(seen);
  if ((isPrice || amount.trim() !== '') && parsePrice(amount) === undefined) return 'amount';
  // 前から入っている長いものは、断らずに残す
  const isLong = note.trim().length > MAX_SHORT_NOTE_LENGTH && note.trim() !== seen?.note?.trim();
  return isLong ? 'note' : null;
}

/** @param linked 続く支払いとして数えるなら、その支払いと周期 */
export function toRenewal(
  id: string,
  deadlineId: string,
  { dueOn: next, ...input }: RenewalInput,
  linked: { readonly paymentId: string; readonly every: number } | undefined,
): Renewal | null {
  const [dueOn, on] = [parseCalendarDate(next), parseCalendarDate(input.on)];
  if (!dueOn || !on || historyMistake(input) !== null) return null;
  const amount = parsePrice(input.amount);
  const note = input.note.trim();
  return {
    ...{ id, deadlineId, dueOn, on },
    ...(amount !== undefined && { amount, ...linked }),
    ...(note && { note }),
  };
}

/** 直すときの入力 */
export interface HistoryEdit extends HistoryInput {
  /** 払う間隔。続く支払いの金額の記録だけ。なければ、いまのまま */
  readonly every?: number | undefined;
}

/** 払う間隔を直せる、続く支払いの金額の記録。更新と一緒に払ったものも入る */
export const hasCycle = ({ paymentId, every }: HistoryEntry): boolean =>
  paymentId !== undefined && every !== undefined;

export const historyInput = ({ on, amount, every, note }: HistoryEntry): HistoryEdit => ({
  on,
  amount: amount === undefined ? '' : String(amount),
  every,
  note: note ?? '',
});

/** 更新と一緒でない、続く支払いの金額の記録 */
export const isPriceOnly = ({ deadlineId, paymentId }: HistoryEntry): boolean =>
  deadlineId === undefined && paymentId !== undefined;

/** 日・金額・払う間隔・メモだけを直す。どの期限と支払いのものかは変えない */
export function toHistory(seen: HistoryEntry, input: HistoryEdit): HistoryEntry | null {
  const on = parseCalendarDate(input.on);
  if (!on || historyMistake(input, seen) !== null) return null;
  const amount = parsePrice(input.amount);
  const note = input.note.trim();
  const { id, deadlineId, previousDueOn, paymentId } = seen;
  const every = hasCycle(seen) ? (input.every ?? seen.every) : seen.every;
  // 範囲を外れて入っていた間隔も、触っていなければ残す
  if (every !== seen.every && !isPeriod(every)) return null;
  return {
    ...{ id, on },
    ...(deadlineId !== undefined && { deadlineId }),
    ...(previousDueOn !== undefined && { previousDueOn }),
    ...(amount !== undefined && {
      ...(paymentId !== undefined && { paymentId }),
      amount,
      ...(every !== undefined && { every }),
    }),
    ...(note && { note }),
  };
}

const isName = (text: string, before?: string, length = MAX_TEXT_LENGTH): boolean =>
  text.trim() !== '' && (text.trim().length <= length || text.trim() === before?.trim());

/** 手放した記録の入力。日のほかは、空でよい */
export interface DisposalInput {
  readonly disposedOn: string;
  readonly how: DisposalWay | '';
  readonly amount: string;
  readonly to: string;
}

export function disposalMistake(
  { disposedOn, amount, to }: DisposalInput,
  today: CalendarDate,
): 'disposedOn' | 'amount' | 'to' | null {
  const on = parseCalendarDate(disposedOn);
  if (!on || on > today) return 'disposedOn';
  if (amount.trim() !== '' && parsePrice(amount) === undefined) return 'amount';
  return to.trim().length > MAX_TEXT_LENGTH ? 'to' : null;
}

export function toDisposal({ how, amount: text, to: entered }: DisposalInput): Disposal {
  const [amount, to] = [parsePrice(text), entered.trim()];
  return {
    ...(how !== '' && { how }),
    ...(amount !== undefined && { amount }),
    ...(to && { to }),
  };
}
