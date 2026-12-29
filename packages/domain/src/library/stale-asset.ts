import { isGold, isStaleQuote, latestQuote } from './asset.ts';
import { type CalendarDate, daysBetween } from './calendar-date.ts';
import { paysDividends } from './dividend.ts';
import { heldLots, isHeld } from './holding.ts';
import { accepts, kindOf } from './kinds.ts';
import type { NewerProduct, Product } from './product.ts';

// 資産の、調べ直すもの (docs/assets.md の「エージェント」)

type AnyProduct = Product | NewerProduct;

/** 調べ直すもの。値段・配当の予定・会社のこと */
export type StaleItem = 'price' | 'dividends' | 'profile';

/** 配当と会社のことを、確かめてから古いとみなすまで (日) */
const FACTS_LIFETIME_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

/** 値段が要るか。数の分かる持ち分がなければ、値段があっても評価額を出せない */
export const needsQuotes = (
  product: Pick<AnyProduct, 'asset' | 'lots' | 'trades' | 'tradeSums'>,
): boolean => heldLots(product).some(isHeld);

/** 時計の進んだ端末で入れたものが、いつまでも新しく見えないように、先のものも古いとみなす */
const isOld = (checkedAt: number, now: number): boolean =>
  Math.abs(now - checkedAt) >= FACTS_LIFETIME_DAYS * DAY;

/**
 * 古いか、まだ入っていないもの。手放したものと、持ち分のないものには、何もない。
 * 金には、配当も会社のこともない
 */
export function staleItemsOf(product: AnyProduct, now: number, today: CalendarDate): StaleItem[] {
  const { asset } = product;
  if (!asset || !accepts(kindOf(product), 'asset') || !needsQuotes(product)) return [];
  if (product.disposedOn !== undefined || product.deletedAt !== undefined) return [];
  const quote = latestQuote(product, today);
  const stale: StaleItem[] = !quote || isStaleQuote(quote, now) ? ['price'] : [];
  if (isGold(asset)) return stale;
  if (paysDividends(product) && hasOldDividends(product, now)) stale.push('dividends');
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
