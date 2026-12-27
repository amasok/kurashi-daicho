import { type CalendarDate, daysBetween, lastDayOfPeriod } from './calendar-date.ts';
import type { NewerProduct, Product, Warranty, WarrantyType } from './product.ts';

export const WARRANTY_NAMES: Record<WarrantyType, string> = {
  maker: 'メーカー保証',
  extended: '延長保証',
};

/** 残りがこの日数以内なら「もうすぐ切れます」 */
const EXPIRING_WITHIN_DAYS = 30;

export interface WarrantyState {
  /** 保証が続く最後の日 */
  readonly expiresOn: CalendarDate;
  /** 残りの日数。最後の日は 0、終わった後は負の数 */
  readonly daysLeft: number;
  readonly phase: 'active' | 'expiring' | 'expired';
}

/** 期限は保存せず、そのつど計算する。始まりの日も購入日もなければ、決まらない */
export function warrantyExpiry(
  warranty: Warranty,
  purchasedOn: CalendarDate | undefined,
): CalendarDate | undefined {
  if (warranty.endsOn !== undefined) return warranty.endsOn;
  const start = warranty.startsOn ?? purchasedOn;
  return start === undefined ? undefined : lastDayOfPeriod(start, warranty.months);
}

/** today は、端末の今日の日付 */
export function warrantyState(expiresOn: CalendarDate, today: CalendarDate): WarrantyState {
  const daysLeft = daysBetween(today, expiresOn);
  const phase = daysLeft < 0 ? 'expired' : daysLeft <= EXPIRING_WITHIN_DAYS ? 'expiring' : 'active';
  return { expiresOn, daysLeft, phase };
}

/** 一覧に出す期限。まだ切れていない中で最も近いもの。すべて終わっていれば、最後に終わったもの */
export function nearestWarranty(
  { warranties, purchasedOn }: Product | NewerProduct,
  today: CalendarDate,
): WarrantyState | undefined {
  const states = warranties
    .map((warranty) => warrantyExpiry(warranty, purchasedOn))
    .filter((expiresOn) => expiresOn !== undefined)
    .sort()
    .map((expiresOn) => warrantyState(expiresOn, today));
  return states.find(({ phase }) => phase !== 'expired') ?? states.at(-1);
}
