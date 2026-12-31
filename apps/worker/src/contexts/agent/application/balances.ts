import {
  balanceChange,
  balancesOf,
  type CalendarDate,
  currencyOf,
  dollarAmountInYen,
  hasLongNumber,
  isCash,
  isDollar,
  latestBalance,
  type Product,
} from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { yenOfSen } from './rates.ts';
import type { AnyProduct } from './records.ts';

// 現金・預金の残高 (docs/assets.md の「現金・預金」)。資産をすべて見せるトークンにだけ使う

/** 1 度に返す残高の数 */
const SHOWN_BALANCES = 10;

export interface GivenBalance {
  /** 口座の通貨の額。円は整数、ドルは小数 2 桁まで。0 も正しい */
  readonly balance?: number | undefined;
  /** いつの残高か。`balance` と一緒に渡す */
  readonly balanceOn?: string | undefined;
}

export const shownBalance = (product: AnyProduct, today: CalendarDate) => {
  const last = latestBalance(product, today);
  return last && { amount: last.amount, on: last.on };
};

/**
 * 値段・持ち分・配当の項目は、ないことも返さない
 * @param rate ドルの口座を円にする、いまのレート。なければ、円の額を返さない
 */
export function cashSummary(product: AnyProduct, today: CalendarDate, rate: UsdRate | undefined) {
  const { asset } = product;
  const balance = shownBalance(product, today);
  return {
    asset: { type: 'cash', holder: asset?.holder, currency: currencyOf(asset) },
    balance,
    total: { value: balance?.amount },
    ...(isDollar(asset) &&
      balance &&
      rate && {
        totalInYen: {
          value: dollarAmountInYen(balance.amount, rate.sen),
          ...{ usdRate: yenOfSen(rate.sen), rateOn: rate.on },
        },
      }),
  } as const;
}

export function cashOf(product: AnyProduct, today: CalendarDate, rate: UsdRate | undefined) {
  const change = balanceChange(product, today);
  return {
    ...cashSummary(product, today, rate),
    balanceChange: change && { amount: change.amount, from: change.from.on },
    balances: balancesOf(product, today)
      .reverse()
      .slice(0, SHOWN_BALANCES)
      .map(({ on, amount }) => ({ on, amount })),
  };
}

/** 口座番号を書きやすい所。ほかの資産では、名前にもコードなどの数字が入るので、現金・預金だけで断る */
export const hasAccountNumber = (
  asset: Product['asset'],
  texts: readonly (string | null | undefined)[],
): boolean => isCash(asset) && texts.some((text) => text != null && hasLongNumber(text));
