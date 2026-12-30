import {
  type Balance,
  type CalendarDate,
  isBalance,
  parseCalendarDate,
} from '@torisetsu/domain/library';
import { textOf } from './asset-input.ts';
import { parseMoney } from './price.ts';

// 現金・預金の残高の入力 (docs/assets.md の「現金・預金」)。どちらも文字列のまま持つ

export type BalanceFields = Readonly<Record<'on' | 'amount', string>>;

export const balanceFields = (
  balance: Balance | undefined,
  today: CalendarDate,
): BalanceFields => ({ on: balance?.on ?? today, amount: textOf(balance?.amount) });

/** 登録のときに、残高を入れていない。日付は、はじめから入っている */
export const isBlankBalance = ({ amount }: BalanceFields): boolean => amount.trim() === '';

/** @returns 決まりに合わなければ、直してもらう欄 */
export function toBalance(
  fields: BalanceFields,
  today: CalendarDate,
  before?: Balance,
): Pick<Balance, 'on' | 'amount'> | keyof BalanceFields {
  const on = parseCalendarDate(fields.on);
  const amount = parseMoney(fields.amount, 'jpy', 0);
  if (!isBalance(amount)) return 'amount';
  return !on || (on > today && on !== before?.on) ? 'on' : { on, amount };
}
