import { isMmf, roundedYen, scaled } from './asset.ts';
import { latestBalance } from './balance.ts';
import { isBondRate } from './bond.ts';
import type { CalendarDate } from './calendar-date.ts';
import type { Dividend, NewerProduct, Product } from './product.ts';

// MMF の、利回りからの分配金の見込み (docs/assets.md の「MMF」)。払った額は `mmf-cost.ts`

/** 年の利回り。0.001 % を 1 とする整数で、100 % まで。債券の利率と同じ */
export const isYieldRate = isBondRate;

/** 年の利回りを、1 か月分にする。`isYieldRate` の 100 % × 12 か月 */
const MONTHLY = 1_200_000n;
const DECIMALS = 10_000;

/**
 * 毎月 1 回ずつ、1 年分。額は、いまの残高の 1 か月分の合計で、税を引く前。通貨は口座と同じ。
 * 利回りか残高がなければ空
 */
export function mmfPlans(
  product: Pick<Product | NewerProduct, 'asset' | 'balances'>,
  today: CalendarDate,
): Dividend[] {
  const { asset } = product;
  const rate = asset?.yieldRate;
  const last = latestBalance(product, today);
  if (!isMmf(asset) || rate === undefined || !isYieldRate(rate) || !last) return [];
  const amount = (roundedYen(scaled(last.amount) * BigInt(rate), MONTHLY) ?? 0) / DECIMALS;
  if (amount === 0) return [];
  return Array.from({ length: 12 }, (_, index) => ({
    ...{ id: `mmf-${String(index + 1)}`, amount, month: index + 1 },
    checkedAt: last.checkedAt,
  }));
}
