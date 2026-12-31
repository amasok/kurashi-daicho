import {
  type Balance,
  type CalendarDate,
  isBalance,
  parseCalendarDate,
} from '@torisetsu/domain/library';
import type { Currency } from '@torisetsu/domain/rates';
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

/** 打っている残高。円は整数、ドルは小数 2 桁まで。読めないか、範囲の外なら undefined */
export function readBalance(text: string, currency: Currency): number | undefined {
  const amount = parseMoney(text, currency, currency === 'usd' ? 2 : 0);
  return isBalance(amount, currency) ? amount : undefined;
}

/**
 * @param currency 口座の通貨
 * @returns 決まりに合わなければ、直してもらう欄
 */
export function toBalance(
  fields: BalanceFields,
  today: CalendarDate,
  currency: Currency,
  before?: Balance,
): Pick<Balance, 'on' | 'amount'> | keyof BalanceFields {
  const on = parseCalendarDate(fields.on);
  const amount = readBalance(fields.amount, currency);
  if (amount === undefined) return 'amount';
  return !on || (on > today && on !== before?.on) ? 'on' : { on, amount };
}
