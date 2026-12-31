import { markItemChecked } from './agent-mark.ts';
import { isMmf } from './asset.ts';
import { latestBalance } from './balance.ts';
import type { CalendarDate } from './calendar-date.ts';
import { without } from './entries.ts';
import { accepts, kindOf } from './kinds.ts';
import { isYieldRate } from './mmf.ts';
import { MAX_BALANCE, type Product } from './product.ts';
import { sized } from './record-input.ts';

// MMF の、利回りと、円で払った額を入れる (docs/assets.md の「MMF」)

/** 円で払った額。分配金だけで増えた口座もあるので、残高より小さくても断らない */
export const isPaidYen = (yen: number): boolean =>
  Number.isInteger(yen) && yen >= 1 && yen <= MAX_BALANCE;

/** 省いたものは前のまま。null なら、なくす */
export interface MmfInput {
  readonly yieldRate?: number | null | undefined;
  /** いまの残高の分の額。いちばん新しい残高の日と額に結び付ける */
  readonly paidYen?: number | null | undefined;
}

/** @returns 残高がないか 0 なのに、払った額を渡していれば `no-balance` */
export function withMmf(
  product: Product,
  { yieldRate, paidYen }: MmfInput,
  today: CalendarDate,
  now: number,
): Product | 'invalid' | 'no-balance' | 'too-large' {
  const { asset } = product;
  if (!asset || !isMmf(asset) || !accepts(kindOf(product), 'asset')) return 'invalid';
  if (yieldRate != null && !isYieldRate(yieldRate)) return 'invalid';
  if (paidYen != null && !isPaidYen(paidYen)) return 'invalid';
  const last = latestBalance(product, today);
  if (paidYen != null && !last?.amount) return 'no-balance';
  return sized(product, {
    ...markItemChecked(product, 'asset'),
    asset: {
      ...without(asset, [
        ...(yieldRate === undefined ? [] : ['yieldRate' as const]),
        ...(paidYen === undefined ? [] : ['paid' as const]),
      ]),
      ...(yieldRate != null && { yieldRate }),
      ...(paidYen != null && last && { paid: { yen: paidYen, on: last.on, balance: last.amount } }),
    },
    editedAt: now,
  });
}
