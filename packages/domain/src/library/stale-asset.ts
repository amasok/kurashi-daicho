import { isAtPar, isBond, isCrypto, isGold, isStaleQuote, latestQuote } from './asset.ts';
import { isMatured, needsRate } from './bond.ts';
import { type CalendarDate, daysBetween } from './calendar-date.ts';
import { plansDividends } from './dividend.ts';
import { holdsAny } from './holding.ts';
import { accepts, kindOf } from './kinds.ts';
import type { NewerProduct, Product } from './product.ts';

// 資産の、調べ直すもの (docs/assets.md の「エージェント」)

type AnyProduct = Product | NewerProduct;

/** 調べ直すもの。値段・債券の変動する利率・配当の予定・会社のこと */
export type StaleItem = 'price' | 'rate' | 'dividends' | 'profile';

/** 配当と会社のことを、確かめてから古いとみなすまで (日) */
const FACTS_LIFETIME_DAYS = 30;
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
  !isAtPar(asset) && !isMatured(asset, today);

/** 時計の進んだ端末で入れたものが、いつまでも新しく見えないように、先のものも古いとみなす */
const isOld = (checkedAt: number, now: number): boolean =>
  Math.abs(now - checkedAt) >= FACTS_LIFETIME_DAYS * DAY;

/** 値段などを調べ直していく資産か。手放したものと、持ち分のないものは違う */
export const isKeptPriced = (product: AnyProduct): boolean =>
  product.asset !== undefined &&
  accepts(kindOf(product), 'asset') &&
  holdsAny(product) &&
  product.disposedOn === undefined &&
  product.deletedAt === undefined;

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
    isQuoted(asset, today) && (!quote || isStaleQuote(quote, now)) ? ['price'] : [];
  if (needsRate(product, now, today)) stale.push('rate');
  if (isGold(asset) || isBond(asset) || isCrypto(asset)) return stale;
  if (plansDividends(product) && hasOldDividends(product, now)) stale.push('dividends');
  const { profile } = asset;
  if (!profile || Math.abs(daysBetween(profile.on, today)) >= FACTS_LIFETIME_DAYS) {
    stale.push('profile');
  }
  return stale;
}

/** 予定がないものは、「ない」と確かめた時刻で決める */
function hasOldDividends({ asset, dividends = [] }: AnyProduct, now: number): boolean {
  if (dividends.length > 0) return dividends.some(({ checkedAt }) => isOld(checkedAt, now));
  const checkedAt = asset?.dividendsCheckedAt;
  return checkedAt === undefined || isOld(checkedAt, now);
}
