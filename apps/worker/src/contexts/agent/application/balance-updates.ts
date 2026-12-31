import {
  type Balance,
  balanceChange,
  balanceDifference,
  type CalendarDate,
  currencyOf,
  isDollar,
  isMmf,
  latestBalance,
  needsBalance,
  type Product,
  setBalance,
  type StaleItem,
} from '@torisetsu/domain/library';
import type { Currency } from '@torisetsu/domain/rates';
import { type AssetRefusal, assetProblemOr, currencyProblem, isJustChecked } from './assets.ts';
import type { GivenBalance } from './balances.ts';

// 現金・預金と MMF の残高を、古くなったら返し、入れる (docs/assets.md の「現金・預金」)

/** `list_stale_assets` が、更新を頼む項目 */
export type StaleName = StaleItem | 'dividendPaid' | 'benefits' | 'balance';

interface StaleBalance {
  readonly id: string;
  readonly name: string;
  readonly nickname?: string | undefined;
  readonly type: 'cash' | 'mmf';
  readonly holder?: string | undefined;
  readonly currency: Currency | undefined;
  /** 前の残高の日。調べる間に外へ出さないように、額は返さない */
  readonly lastOn?: string | undefined;
  readonly stale: readonly StaleName[];
  /** ほかの資産だけのもの */
  readonly missingDividends?: undefined;
  readonly benefits?: undefined;
}

export function shownStaleBalance(
  id: string,
  product: Product,
  at: number,
  today: CalendarDate,
): readonly StaleBalance[] {
  if (!needsBalance(product, at, today)) return [];
  const { name, nickname, asset } = product;
  const lastOn = latestBalance(product, today)?.on;
  const type = isMmf(asset) ? 'mmf' : 'cash';
  const place = { id, name, nickname, type, holder: asset?.holder } as const;
  return [{ ...place, currency: currencyOf(asset), lastOn, stale: ['balance'] }];
}

/** 入れた残高と、前の残高との差。どれも口座の通貨の額。前の残高がなければ、差もない */
export interface EnteredBalance {
  readonly amount: number;
  readonly on: string;
  readonly previous?: { readonly amount: number; readonly on: string };
  readonly change?: number;
  /** ドルの口座だけ */
  readonly currency?: 'usd';
}

/** 日付を比べた、いまの残高 */
export interface LastBalance {
  readonly amount: number;
  readonly on: string;
  /** ドルの口座だけ */
  readonly currency?: 'usd';
}

/**
 * 渡された残高を入れる。大きく動くのがふつうなので、額では断らず、前の残高との差を返す
 * @returns 確かめたばかりの同じ残高なら、渡された記録をそのまま返す
 */
export function withGivenBalance(
  product: Product,
  {
    balance: amount,
    balanceOn,
    currency,
  }: GivenBalance & { readonly currency?: Currency | undefined },
  today: CalendarDate,
  at: number,
):
  | { readonly after: Product; readonly balance: EnteredBalance }
  | {
      readonly refusal: AssetRefusal | 'older-balance';
      readonly lastBalance?: LastBalance;
    } {
  if (amount === undefined || balanceOn === undefined) return { refusal: 'only-balance' };
  const wrong = currencyProblem(product, currency, true);
  if (wrong) return { refusal: wrong };
  const unit = isDollar(product.asset) ? ({ currency: 'usd' } as const) : {};
  const on = balanceOn as CalendarDate;
  if (on > today) return { refusal: 'future-date' };
  const last = latestBalance(product, today);
  const comparedTo = (previous: Balance | undefined): EnteredBalance => ({
    ...{ amount, on },
    ...(previous && {
      previous: { amount: previous.amount, on: previous.on },
      change: balanceDifference(amount, previous.amount),
    }),
    ...unit,
  });
  if (last && on < last.on) {
    return { refusal: 'older-balance', lastBalance: { amount: last.amount, on: last.on, ...unit } };
  }
  if (last?.on === on && last.amount === amount && isJustChecked(last.checkedAt, at)) {
    // 応答だけが失われて送り直されたときも、差で間違いに気づけるように、その前の残高と比べる
    return { after: product, balance: comparedTo(balanceChange(product, today)?.from) };
  }
  const after = assetProblemOr(setBalance(product, { on, amount }, at));
  if (typeof after === 'string') return { refusal: after };
  const { agent } = product;
  return { after: agent ? { ...after, agent } : after, balance: comparedTo(last) };
}
