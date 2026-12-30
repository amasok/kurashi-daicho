import { isStock } from './asset.ts';
import { addMonths, type CalendarDate } from './calendar-date.ts';
import { without } from './entries.ts';
import type { Asset, NewerProduct, Product } from './product.ts';
import { sized } from './record-input.ts';

// 株の、次の決算発表日 (docs/assets.md の「次の決算発表日」)

/** これより先の日は、年の間違いとみなす */
const MAX_AHEAD_MONTHS = 12;

type Dated = Pick<Product | NewerProduct, 'asset'>;

/** 次の決算発表日。株だけ。過ぎた日も、次の日を入れるまで残る */
export const earningsDayOf = ({ asset }: Dated): CalendarDate | undefined =>
  isStock(asset) ? asset?.earningsOn : undefined;

/** 画面に出す日。過ぎた日は、エージェントが次の日を入れるまで出さない */
export function comingEarningsDay(product: Dated, today: CalendarDate): CalendarDate | undefined {
  const on = earningsDayOf(product);
  return on !== undefined && on >= today ? on : undefined;
}

/** 決算の情報を調べるか。引け後に出ることが多いので、その日から、次の日を入れるか空にするまで */
export function needsEarnings(product: Dated, today: CalendarDate): boolean {
  const on = earningsDayOf(product);
  return on !== undefined && on <= today;
}

export type EarningsProblem =
  /** 株ではない */
  | 'not-stock'
  /** 明日から 1 年先までの日ではない */
  | 'out-of-range'
  /** まだ来ていない発表日を、空にしようとした */
  | 'ahead'
  | 'too-large';

/**
 * 次の決算発表日を入れる
 * @param on まだ発表されていなければ undefined。過ぎた日を空にして、会社のことを確かめるときまで頼まない
 */
export function setEarningsDay(
  product: Product,
  on: CalendarDate | undefined,
  today: CalendarDate,
  now: number,
): Product | EarningsProblem {
  const { asset } = product;
  if (!asset || !isStock(asset)) return 'not-stock';
  if (on === undefined) {
    if (asset.earningsOn === undefined) return product;
    if (asset.earningsOn > today) return 'ahead';
  } else if (on <= today || on > addMonths(today, MAX_AHEAD_MONTHS)) {
    return 'out-of-range';
  }
  const next: Asset = {
    ...without(asset, ['earningsOn']),
    ...(on !== undefined && { earningsOn: on }),
    earningsCheckedAt: now,
  };
  return sized(product, { ...product, asset: next, editedAt: now });
}
