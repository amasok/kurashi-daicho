import {
  isAtPar,
  isBond,
  isCrypto,
  isGold,
  isStaleQuote,
  keepsBalance,
  latestQuote,
} from './asset.ts';
import { takesBenefits } from './benefit.ts';
import { isMatured, needsRate } from './bond.ts';
import { addMonths, type CalendarDate, dateInJapan, daysBetween } from './calendar-date.ts';
import { needsEarnings } from './earnings.ts';
import { holdDayOf, isMonth, plansDividends } from './dividend.ts';
import { holdsAny } from './holding.ts';
import { accepts, kindOf } from './kinds.ts';
import type { Dividend, NewerProduct, Product } from './product.ts';

// 資産の、調べ直すもの (docs/assets.md の「エージェント」)

type AnyProduct = Product | NewerProduct;

/** 調べ直すもの。値段・債券の変動する利率・決算・配当の予定・会社のこと */
export type StaleItem = 'price' | 'rate' | 'earnings' | 'dividends' | 'profile';

/** 配当と会社のことを、確かめてから古いとみなすまで (日) */
const FACTS_LIFETIME_DAYS = 30;
/** 株主優待を、確かめてから古いとみなすまで (日) */
const BENEFITS_LIFETIME_DAYS = 90;
const DAY = 24 * 60 * 60 * 1000;

/**
 * 値段が要るか。数の分かる持ち分がなければ、値段があっても評価額を出せない。個人向け国債は額面のままで、
 * 満期の来た債券は、お金が返ってくるのを待つだけなので、要らない
 */
export const needsQuotes = (
  product: Pick<AnyProduct, 'asset' | 'lots' | 'trades' | 'tradeSums'>,
  today: CalendarDate,
): boolean => isQuoted(product.asset, today) && holdsAny(product);

const isQuoted = (asset: AnyProduct['asset'], today: CalendarDate): boolean =>
  !isAtPar(asset) && !keepsBalance(asset) && !isMatured(asset, today);

/** 時計の進んだ端末で入れたものが、いつまでも新しく見えないように、先のものも古いとみなす */
const isOld = (checkedAt: number, now: number, days = FACTS_LIFETIME_DAYS): boolean =>
  Math.abs(now - checkedAt) >= days * DAY;

/** 値段などを調べ直していく資産か。手放したものと、持ち分のないものと、残高で持つものは違う */
export const isKeptPriced = (product: AnyProduct): boolean =>
  product.asset !== undefined &&
  accepts(kindOf(product), 'asset') &&
  !keepsBalance(product.asset) &&
  product.disposedOn === undefined &&
  product.deletedAt === undefined &&
  holdsAny(product);

/**
 * 古いか、まだ入っていないもの。手放したものと、持ち分のないものには、何もない。
 * 金と債券と暗号資産には、配当の予定も会社のこともない
 */
export function staleItemsOf(product: AnyProduct, now: number, today: CalendarDate): StaleItem[] {
  const { asset } = product;
  if (!asset || !isKeptPriced(product)) return [];
  const quote = latestQuote(product, today);
  const stale: StaleItem[] =
    // 持っていることは、もう確かめてある
    isQuoted(asset, today) && (!quote || isStaleQuote(quote, now, asset)) ? ['price'] : [];
  if (needsRate(product, now, today)) stale.push('rate');
  if (isGold(asset) || isBond(asset) || isCrypto(asset)) return stale;
  if (needsEarnings(product, today)) stale.push('earnings');
  if (plansDividends(product) && hasOldDividends(product, now, today)) stale.push('dividends');
  const { profile } = asset;
  if (!profile || Math.abs(daysBetween(profile.on, today)) >= FACTS_LIFETIME_DAYS) {
    stale.push('profile');
  }
  return stale;
}

/** 予定がないものは、「ない」と確かめた時刻で決める */
function hasOldDividends(
  { asset, dividends = [] }: AnyProduct,
  now: number,
  today: CalendarDate,
): boolean {
  if (dividends.length > 0) {
    return dividends.some(
      (dividend) => isOld(dividend.checkedAt, now) || isPastHold(dividend, today),
    );
  }
  const checkedAt = asset?.dividendsCheckedAt;
  return checkedAt === undefined || isOld(checkedAt, now);
}

/**
 * 株主優待を調べ直すか。確かめていないか、90 日たったか、確かめた後に、権利の決まる月が終わったとき。
 * 優待の有無が分かるので、「値段の更新だけ」のトークンのためには呼ばない
 */
export function needsBenefits(product: AnyProduct, now: number, today: CalendarDate): boolean {
  if (!takesBenefits(product)) return false;
  const checkedAt = product.asset?.benefitsCheckedAt;
  const isDue =
    checkedAt === undefined ||
    isOld(checkedAt, now, BENEFITS_LIFETIME_DAYS) ||
    isPastRights(product, checkedAt, today);
  return isDue && isKeptPriced(product);
}

/** 確かめた後に、優待の権利が決まる月が終わったか */
function isPastRights(
  { benefits = [] }: Pick<AnyProduct, 'benefits'>,
  checkedAt: number,
  today: CalendarDate,
): boolean {
  if (benefits.length === 0) return false;
  const checkedIn = monthIndex(dateInJapan(checkedAt));
  // 確かめた月から先月まで
  const ended = monthIndex(today) - checkedIn;
  return benefits.some(({ months }) =>
    months.some((month) => isMonth(month) && (month - 1 - (checkedIn % 12) + 12) % 12 < ended),
  );
}
/** 西暦 0 年 1 月からの月の数 */
const monthIndex = (day: CalendarDate): number =>
  Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;

/** 確かめた後に、「いつまで持つか」の日が過ぎたか。その日のうちに確かめたものも、過ぎてからもう一度確かめる */
export function isPastHold(
  dividend: Pick<Dividend, 'holdUntil' | 'checkedAt'>,
  today: CalendarDate,
): boolean {
  const day = lastHoldBefore(dividend, today);
  return day !== undefined && dateInJapan(dividend.checkedAt) <= day;
}

/** `before` より前で、いちばん近い「いつまで持つか」。2 月 29 日は、うるう年でなければ 28 日にする */
export function lastHoldBefore(
  { holdUntil }: Pick<Dividend, 'holdUntil'>,
  before: CalendarDate,
): CalendarDate | undefined {
  const day = holdDayOf(holdUntil);
  if (!day) return undefined;
  const years = Number(before.slice(0, 4)) - Number(day.slice(0, 4));
  const on = addMonths(day, years * 12);
  return on < before ? on : addMonths(day, (years - 1) * 12);
}

/** 権利の決まる日のある種類。投資信託は、決算日に持っていれば分配金が入る */
const HOLD_DAY_TYPES: readonly string[] = ['stock-jp', 'stock-foreign', 'etf'];
/** 「いつまで持つか」の入っていない予定の月 */
export const monthsWithoutHold = ({
  asset,
  dividends = [],
}: Pick<AnyProduct, 'asset' | 'dividends'>): number[] =>
  asset && HOLD_DAY_TYPES.includes(asset.type)
    ? [
        ...new Set(
          dividends.flatMap(({ month, holdUntil }) => (holdDayOf(holdUntil) ? [] : [month])),
        ),
      ].sort((a, b) => a - b)
    : [];
