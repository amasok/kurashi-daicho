import type { CalendarDate } from './calendar-date.ts';
import { hasDollars, isKnownFormat } from './currency.ts';
import { currentPriceEntry, paymentDays } from './money.ts';
import { type Loan, MAX_PRICE, type NewerProduct, type Payment, type Product } from './product.ts';

// ローンの返済の目安 (元利均等)。返済額と返済の日は、金額の記録から取る (docs/stage-6.md の「お金」)

/** `Loan` の `rate` の、1 % あたりの数 */
const RATE_PER_PERCENT = 1000;
/** 年利の上限 (100 %) */
export const MAX_LOAN_RATE = 100 * RATE_PER_PERCENT;
/** 残高の日から数える、返済の回数の上限。毎月なら 60 年分 */
export const MAX_LOAN_ROUNDS = 720;

export const percentOfRate = (rate: number): number => rate / RATE_PER_PERCENT;
/** 小数 3 桁までの % から。4 桁目からは丸める */
export const rateOfPercent = (percent: number): number => Math.round(percent * RATE_PER_PERCENT);

export type LoanProblem =
  /** 残高か金利が、範囲を外れている */
  | 'broken'
  /** 残高の日が、まだ来ていない */
  | 'future'
  | 'no-price'
  /** ドルの金額がある。円の残高からは引けない */
  | 'dollars'
  /** 返済額が利息以下で、残りが減らない */
  | 'not-decreasing'
  /** 残高の日が古すぎて、回数の上限までに今日へ届かない */
  | 'too-many-rounds';

/** 1 回の返済の内訳 (円)。返済額が残りより多ければ、残りまで */
export interface LoanRound {
  readonly on: CalendarDate;
  readonly principal: number;
  readonly interest: number;
}

export type LoanEstimate =
  | {
      readonly status: 'repaying';
      /** 今日の時点の残り。今日が返済の日なら、その返済の前 */
      readonly balance: number;
      /** 今日以後で最初の返済 */
      readonly next: LoanRound;
      /** 最後の返済の日。途中で払うのを止めるか、減らなくなるか、回数の上限を超えるなら undefined */
      readonly endsOn: CalendarDate | undefined;
    }
  /** 止めたか手放したので、これから返す回がない。残りは、その時点のもの */
  | { readonly status: 'stopped'; readonly balance: number }
  /** 残高が 0。計算の上で返し終えたなら、その日も入れる */
  | { readonly status: 'finished'; readonly endedOn: CalendarDate | undefined }
  | { readonly status: 'unknown'; readonly problem: LoanProblem };

/**
 * ローンの残りと、次の返済の元金と利息の目安
 * @returns ローンでないか、知らない `format` で額の単位が分からなければ undefined
 */
export function loanEstimate(
  product: Product | NewerProduct,
  payment: Payment,
  today: CalendarDate,
): LoanEstimate | undefined {
  const { loan } = payment;
  if (!loan || !isKnownFormat(product)) return undefined;
  if (hasDollars(product, payment.id)) return unknown('dollars');
  if (!isUsable(loan)) return unknown('broken');
  if (loan.on > today) return unknown('future');
  let { balance } = loan;
  if (balance === 0) return { status: 'finished', endedOn: undefined };
  let coming: { readonly balance: number; readonly next: LoanRound } | undefined;
  /** 終わりまでたどれなかった。次の返済が分かっていれば、そこまでを返す */
  const stuck = (problem: LoanProblem): LoanEstimate =>
    coming ? { status: 'repaying', ...coming, endsOn: undefined } : unknown(problem);
  let rounds = 0;
  for (const { on, amount, every } of paymentDays(product, payment, loan.on)) {
    rounds += 1;
    if (rounds > MAX_LOAN_ROUNDS) return stuck('too-many-rounds');
    const interest = interestOf(balance, loan.rate, every);
    if (amount <= interest) return stuck('not-decreasing');
    const principal = Math.min(amount - interest, balance);
    if (on >= today) coming ??= { balance, next: { on, principal, interest } };
    balance -= principal;
    if (balance === 0) {
      return coming
        ? { status: 'repaying', ...coming, endsOn: on }
        : { status: 'finished', endedOn: on };
    }
  }
  if (coming) return { status: 'repaying', ...coming, endsOn: undefined };
  return rounds === 0 && !currentPriceEntry(product, payment.id, today)
    ? unknown('no-price')
    : { status: 'stopped', balance };
}

const unknown = (problem: LoanProblem): LoanEstimate => ({ status: 'unknown', problem });

const isUsable = ({ balance, rate }: Loan): boolean =>
  isWithin(balance, MAX_PRICE) && isWithin(rate, MAX_LOAN_RATE);
const isWithin = (value: number, max: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= max;

const YEAR = 12 * 100 * RATE_PER_PERCENT;
/**
 * 残高 × 年利 ÷ 12 × 月数。円未満は切り捨てる。そのまま掛けると、正しく表せる整数の範囲を超えるので、
 * 割り切れる分と余りに分ける
 */
function interestOf(balance: number, rate: number, months: number): number {
  const factor = rate * months;
  const rest = balance % YEAR;
  return ((balance - rest) / YEAR) * factor + Math.floor((rest * factor) / YEAR);
}
