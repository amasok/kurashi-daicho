import { keepsBalance } from './asset.ts';
import { markItemChecked } from './agent-mark.ts';
import type { Currency } from '../currency/index.ts';
import type { CalendarDate } from './calendar-date.ts';
import { currencyOf } from './currency.ts';
import { without } from './entries.ts';
import { balanceKey } from './items.ts';
import { accepts, kindOf } from './kinds.ts';
import { toCents } from './money.ts';
import { type Balance, MAX_BALANCE, MAX_TIME, type NewerProduct, type Product } from './product.ts';
import { datedWithin } from './quote-limit.ts';
import { sized } from './record-input.ts';

// 現金・預金と MMF の残高 (docs/assets.md の「現金・預金」)。持ち分も値段も使わず、口座 1 つを 1 つの記録にする

type AnyProduct = Product | NewerProduct;
type WithBalances = Pick<AnyProduct, 'asset' | 'balances'>;

/** 円は整数、ドルは小数 2 桁まで。0 も正しい */
export const isBalance = (
  amount: number | undefined,
  currency: Currency | undefined,
): amount is number =>
  amount !== undefined &&
  amount >= 0 &&
  amount <= MAX_BALANCE &&
  (currency === 'usd'
    ? toCents(amount) === amount
    : currency === 'jpy' && Number.isInteger(amount));

/** 今日までの残高。古い順。額は `currencyOf` の通貨。範囲を外れたものは入れない。残高で持つ種類でなければ空 */
export const balancesOf = (
  { asset, balances = [] }: WithBalances,
  today: CalendarDate,
): Balance[] =>
  keepsBalance(asset)
    ? balances
        .filter(({ on, amount }) => on <= today && isBalance(amount, currencyOf(asset)))
        .sort((a, b) => (a.on < b.on ? -1 : 1))
    : [];

export const latestBalance = (product: WithBalances, today: CalendarDate): Balance | undefined =>
  balancesOf(product, today).at(-1);

/** 残高の差。口座の通貨の額。ドルの小数の引き算で出る、細かいずれを消す */
export const balanceDifference = (last: number, from: number): number => toCents(last - from);

/** いまの残高と、その 1 つ前の残高との差。どちらかがなければ undefined */
export function balanceChange(
  product: WithBalances,
  today: CalendarDate,
): { readonly amount: number; readonly from: Balance } | undefined {
  const [from, last] = balancesOf(product, today).slice(-2);
  return from && last && { amount: balanceDifference(last.amount, from.amount), from };
}

/**
 * 残高を、確かめてから古いとみなすまで (ミリ秒)。毎週同じころに確かめるとき、前の週より少し早くても漏れないように、
 * 7 日より 6 時間短くする
 */
const BALANCE_LIFETIME = (7 * 24 - 6) * 60 * 60 * 1000;

/** 確かめ直すか。値段と同じく、時計の進んだ端末で入れた、ずっと先のものも古いとみなす */
export const isStaleBalance = ({ checkedAt }: Pick<Balance, 'checkedAt'>, now: number): boolean =>
  Math.abs(now - checkedAt) >= BALANCE_LIFETIME;

/**
 * 残高を確かめ直すか。手放したものと消したものは違う。持っていることと残高は「すべて」のトークンにだけ見せるので、
 * 値段の `staleItemsOf` とは分ける
 */
export function needsBalance(product: AnyProduct, now: number, today: CalendarDate): boolean {
  const { asset, disposedOn, deletedAt } = product;
  if (!keepsBalance(asset) || disposedOn !== undefined || deletedAt !== undefined) return false;
  const last = latestBalance(product, today);
  return !last || isStaleBalance(last, now);
}

export type BalanceProblem =
  /** 残高で持つ種類でないか、入れられない額 */
  | 'invalid'
  /** 直すものがない */
  | 'changed'
  /** 残高がいっぱいで、足しても、すぐに間引かれる古い日付 */
  | 'too-old'
  | 'too-large';

/**
 * 残高を入れる。同じ日のものがあれば、置き換える
 * @param before 日付を直すときの、前の日付。その日のものは外す
 */
export function setBalance(
  product: Product,
  balance: Pick<Balance, 'on' | 'amount'>,
  now: number,
  before?: CalendarDate,
): Product | BalanceProblem {
  const { asset, balances = [] } = product;
  if (!accepts(kindOf(product), 'asset') || !keepsBalance(asset)) return 'invalid';
  if (!isBalance(balance.amount, currencyOf(asset))) return 'invalid';
  if (before !== undefined && !balances.some(({ on }) => on === before)) return 'changed';
  const replaced = balances.filter(({ on }) => on === balance.on || on === before);
  // 時計のずれた端末で入れたものを直しても、直したほうを後とみなす。記録として読める時刻は超えない
  const later = Math.max(now, ...replaced.map((each) => each.checkedAt + 1));
  const checkedAt = Math.min(MAX_TIME, later);
  const source = balances.find(({ on }) => on === (before ?? balance.on));
  const entered: Balance = { ...source, ...balance, checkedAt };
  const kept = datedWithin(
    [...balances.filter((each) => !replaced.includes(each)), entered],
    balances.length,
  );
  if (!kept.includes(entered)) return 'too-old';
  const marked = balances
    .filter((each) => !kept.includes(each))
    .reduce((each, gone) => markItemChecked(each, balanceKey(gone)), product);
  return sized(product, withBalances(marked, kept, now));
}

export const removeBalance = (product: Product, on: CalendarDate, now: number): Product =>
  withBalances(
    markItemChecked(product, balanceKey({ on })),
    (product.balances ?? []).filter((balance) => balance.on !== on),
    now,
  );

const withBalances = (
  product: Product,
  balances: readonly Balance[],
  editedAt: number,
): Product => ({
  ...without(product, ['balances']),
  ...(balances.length > 0 && { balances }),
  editedAt,
});
