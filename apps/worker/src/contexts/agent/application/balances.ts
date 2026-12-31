import {
  balanceChange,
  balancesOf,
  type CalendarDate,
  currencyOf,
  dollarAmountInYen,
  hasLongNumber,
  isDollar,
  isMmf,
  keepsBalance,
  latestBalance,
  comingDividends,
  mmfCost,
  percentOfRate,
  type Product,
} from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { yenOfSen } from './rates.ts';
import type { AnyProduct } from './records.ts';

// 現金・預金と MMF の残高 (docs/assets.md の「現金・預金」と「MMF」)。資産をすべて見せるトークンにだけ使う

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
export function balanceSummary(
  product: AnyProduct,
  today: CalendarDate,
  rate: UsdRate | undefined,
) {
  const { asset } = product;
  const balance = shownBalance(product, today);
  return {
    asset: {
      ...{
        type: isMmf(asset) ? 'mmf' : 'cash',
        holder: asset?.holder,
        currency: currencyOf(asset),
      },
      ...shownMmf(product, today),
    },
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

/** MMF の利回りと、円で払った額。差は、分配金の日ごとのレートが要るので、アプリだけで計算する */
function shownMmf(product: AnyProduct, today: CalendarDate) {
  const { asset } = product;
  if (!asset || !isMmf(asset)) return {};
  const { yieldRate, paid } = asset;
  return {
    yieldPercent: yieldRate === undefined ? undefined : percentOfRate(yieldRate),
    paidYen: paid?.yen,
    paidOn: paid?.on,
    // 合うかどうかは残高だけで決まるので、レートは要らない
    ...(mmfCost(product, today, () => undefined).state === 'moved' && { paidOutdated: true }),
  };
}

/** 利回りからの、分配金の見込み。口座の通貨の額で、税を引く前。目安なので、円かセントに丸める */
export function expectedDistributionOf(product: AnyProduct, today: CalendarDate) {
  const months = comingDividends(product, today);
  const [first] = months;
  if (!first) return undefined;
  const rounded = (amount: number) => Number(amount.toFixed(isDollar(product.asset) ? 2 : 0));
  return { perMonth: rounded(first.amount), perYear: rounded(first.amount * months.length) };
}

export function balanceOf(product: AnyProduct, today: CalendarDate, rate: UsdRate | undefined) {
  const change = balanceChange(product, today);
  return {
    ...balanceSummary(product, today, rate),
    balanceChange: change && { amount: change.amount, from: change.from.on },
    balances: balancesOf(product, today)
      .reverse()
      .slice(0, SHOWN_BALANCES)
      .map(({ on, amount }) => ({ on, amount })),
  };
}

/** 口座番号を書きやすい所。ほかの資産では、名前にもコードなどの数字が入るので、残高で持つものだけで断る */
export const hasAccountNumber = (
  asset: Product['asset'],
  texts: readonly (string | null | undefined)[],
): boolean => keepsBalance(asset) && texts.some((text) => text != null && hasLongNumber(text));
