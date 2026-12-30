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
  isEqual,
  kindOf,
  type Loan,
  MAX_SHORT_NOTE_LENGTH,
  MAX_TEXT_LENGTH,
  type NewerProduct,
  nextDueOn,
  noticeDaysOf,
  parseCalendarDate,
  type Payment,
  type Price,
  type Product,
  type Renewal,
} from '@torisetsu/domain/library';
import type { Currency } from '@torisetsu/domain/rates';
import { parsePayment, parsePrice, parseRate, paymentText, rateText } from './price.ts';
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

/** 支払いの入力 */
export interface PaymentInput {
  readonly name: string;
  /** 一緒に払う期限の ID。なければ空 */
  readonly deadlineId: string;
  readonly stoppedOn: string;
  readonly loan: LoanInput;
}

/** ローンの入力。すべて空なら、ローンではない */
export interface LoanInput {
  readonly balance: string;
  /** いつの残高か */
  readonly on: string;
  /** 年利 (%) */
  readonly rate: string;
}

/** 金額の入力 */
export interface PriceInput {
  readonly amount: string;
  /** なければ円 */
  readonly currency?: Currency;
  readonly every: number;
  /** いつからか */
  readonly on: string;
}

export const paymentInput = (payment?: Payment): PaymentInput => ({
  name: payment?.name ?? '',
  deadlineId: payment?.deadlineId ?? '',
  stoppedOn: payment?.stoppedOn ?? '',
  loan: loanInput(payment?.loan),
});

const loanInput = (loan?: Loan): LoanInput =>
  loan
    ? { balance: String(loan.balance), on: loan.on, rate: rateText(loan.rate) }
    : { balance: '', on: '', rate: '' };

/** @param seen 直す前のもの */
export function paymentMistake(
  { name, stoppedOn, loan }: PaymentInput,
  today: CalendarDate,
  seen?: Payment,
): 'name' | 'stoppedOn' | LoanMistake | null {
  if (!isName(name, seen?.name)) return 'name';
  if (!isDateOrBlank(stoppedOn)) return 'stoppedOn';
  return loanMistake(loan, today, seen?.loan);
}

type LoanMistake = 'balance' | 'balanceOn' | 'rate';

/** 3 つそろっているか、すべて空か。前から入っていたものは、触っていなければ断らない */
function loanMistake(input: LoanInput, today: CalendarDate, seen?: Loan): LoanMistake | null {
  if (isEqual(input, loanInput(seen)) || isBlankLoan(input)) return null;
  if (parsePrice(input.balance) === undefined) return 'balance';
  const on = parseCalendarDate(input.on);
  if (!on || on > today) return 'balanceOn';
  return parseRate(input.rate) === undefined ? 'rate' : null;
}

export const isBlankLoan = (input: LoanInput): boolean =>
  Object.values(input).every((text: string) => text.trim() === '');

/** 新しい画面が足した項目は残す */
function toLoan(input: LoanInput, seen?: Loan): Loan | undefined {
  if (isEqual(input, loanInput(seen))) return seen;
  const [balance, on] = [parsePrice(input.balance), parseCalendarDate(input.on)];
  const rate = parseRate(input.rate);
  return balance !== undefined && on && rate !== undefined
    ? { ...seen, balance, on, rate }
    : undefined;
}

/** @param seen 直す前のもの */
export function toPayment(
  id: string,
  input: PaymentInput,
  today: CalendarDate,
  seen?: Payment,
): Payment | null {
  if (paymentMistake(input, today, seen) !== null) return null;
  const stoppedOn = parseCalendarDate(input.stoppedOn);
  const loan = toLoan(input.loan, seen?.loan);
  return {
    id,
    name: input.name.trim(),
    ...(input.deadlineId !== '' && { deadlineId: input.deadlineId }),
    ...(stoppedOn && { stoppedOn }),
    ...(loan && { loan }),
  };
}

export function priceMistake({ amount, currency, on }: PriceInput): 'amount' | 'on' | null {
  if (parsePayment(amount, currency) === undefined) return 'amount';
  return parseCalendarDate(on) ? null : 'on';
}

/** 続く支払いの、金額の記録 */
export function toPriceEntry(
  id: string,
  paymentId: string,
  { amount: text, currency, every, on: date }: PriceInput,
): HistoryEntry | null {
  const [amount, on] = [parsePayment(text, currency), parseCalendarDate(date)];
  return amount !== undefined && on && isPeriod(every)
    ? { id, on, paymentId, amount, ...currencyPart(currency), every }
    : null;
}

/** 記録に入れる通貨。円なら、項目ごと入れない */
export const currencyPart = (currency: Currency | undefined): { readonly currency?: Currency } =>
  currency === 'usd' ? { currency } : {};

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
  /** `amount` の通貨。なければ円 */
  readonly currency?: Currency;
  readonly note: string;
}
export interface RenewalInput extends HistoryInput {
  readonly dueOn: string;
}

/** @param seen 直す前の記録。足すときは渡さない */
export function historyMistake(
  { on, amount, currency, note }: HistoryInput,
  seen?: HistoryEntry,
): 'on' | 'amount' | 'note' | null {
  if (!parseCalendarDate(on)) return 'on';
  // 金額だけの記録は、金額を空にすると、何の記録でもなくなる
  const isPrice = seen !== undefined && isPriceOnly(seen);
  if ((isPrice || amount.trim() !== '') && parsePayment(amount, currency) === undefined) {
    return 'amount';
  }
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
  const amount = parsePayment(input.amount, input.currency);
  const note = input.note.trim();
  return {
    ...{ id, deadlineId, dueOn, on },
    ...(amount !== undefined && { amount, ...currencyPart(input.currency), ...linked }),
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

export const historyInput = ({ on, amount, currency, every, note }: HistoryEntry): HistoryEdit => ({
  on,
  amount: amount === undefined ? '' : paymentText(amount),
  ...currencyPart(currency),
  every,
  note: note ?? '',
});

/** 更新と一緒でない、続く支払いの金額の記録 */
export const isPriceOnly = ({ deadlineId, paymentId }: HistoryEntry): boolean =>
  deadlineId === undefined && paymentId !== undefined;

/** 日・金額・通貨・払う間隔・メモだけを直す。どの期限と支払いのものかは変えない */
export function toHistory(seen: HistoryEntry, input: HistoryEdit): HistoryEntry | null {
  const on = parseCalendarDate(input.on);
  if (!on || historyMistake(input, seen) !== null) return null;
  const amount = parsePayment(input.amount, input.currency);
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
      ...currencyPart(input.currency),
      ...(every !== undefined && { every }),
    }),
    ...(note && { note }),
  };
}

const isName = (text: string, before?: string): boolean =>
  text.trim() !== '' && (text.trim().length <= MAX_TEXT_LENGTH || text.trim() === before?.trim());

/** 手放した記録の入力。日のほかは、空でよい */
export interface DisposalInput {
  readonly disposedOn: string;
  readonly how: DisposalWay | '';
  readonly amount: string;
  readonly to: string;
  /** 契約だけ */
  readonly note: string;
}

export function disposalMistake(
  { disposedOn, amount, to, note }: DisposalInput,
  today: CalendarDate,
): 'disposedOn' | 'amount' | 'to' | 'note' | null {
  const on = parseCalendarDate(disposedOn);
  if (!on || on > today) return 'disposedOn';
  if (amount.trim() !== '' && parsePrice(amount) === undefined) return 'amount';
  if (to.trim().length > MAX_TEXT_LENGTH) return 'to';
  return note.trim().length > MAX_SHORT_NOTE_LENGTH ? 'note' : null;
}

export function toDisposal(input: DisposalInput): Disposal {
  const { how } = input;
  const [amount, to, note] = [parsePrice(input.amount), input.to.trim(), input.note.trim()];
  return {
    ...(how !== '' && { how }),
    ...(amount !== undefined && { amount }),
    ...(to && { to }),
    ...(note && { note }),
  };
}
