import { type CalendarDate, daysBetween, lastDayOfPeriod } from './calendar-date.ts';
import { accepts, kindOf } from './kinds.ts';
import { linksOf, oneLine } from './links.ts';
import { documentsInUse } from './picture.ts';
import type {
  NewerProduct,
  Product,
  ProductDocument,
  ProductLink,
  Warranty,
  WarrantyType,
} from './product.ts';

type AnyProduct = Product | NewerProduct;

export const WARRANTY_NAMES: Record<WarrantyType, string> = {
  maker: 'メーカー保証',
  extended: '延長保証',
};

/** 人が付けた名前。なければ、メーカーと型番で見分ける。どれもなければ undefined */
export const warrantyLabel = ({
  name,
  maker,
  model,
}: Pick<Warranty, 'name' | 'maker' | 'model'>): string | undefined =>
  oneLine(name ?? [maker, model].filter(Boolean).join(' ')).trim() || undefined;

/** 期限などに出す名前。「パネル（メーカー保証）」。名前がなければ「メーカー保証」 */
export function warrantyName(warranty: Warranty): string {
  const label = warrantyLabel(warranty);
  const type = WARRANTY_NAMES[warranty.type];
  return label === undefined ? type : `${label}（${type}）`;
}

/** 書類かリンクが、どの保証のものか。その保証を消していれば undefined */
export const warrantyOf = (
  { kind, warranties }: Pick<AnyProduct, 'kind' | 'warranties'>,
  { warrantyId }: { readonly warrantyId?: string | undefined },
): Warranty | undefined =>
  warrantyId !== undefined && accepts(kindOf({ ...(kind !== undefined && { kind }) }), 'warranties')
    ? warranties.find(({ id }) => id === warrantyId)
    : undefined;

export interface WarrantyGroup {
  readonly warranty: Warranty;
  readonly documents: readonly ProductDocument[];
  readonly links: readonly ProductLink[];
}

/**
 * 保証ごとにまとめて見せる分。名前も、対象になるものも、連絡先も、書類もない保証が 1 つだけなら、まとめても足しにならないので、空にする。
 * 結び付いた書類は、必ずどこかのまとまりに入る
 */
export function warrantyGroups(product: AnyProduct): readonly WarrantyGroup[] {
  if (!accepts(kindOf(product), 'warranties')) return [];
  const [documents, links] = [documentsInUse(product), linksOf(product)];
  const groups = product.warranties.map((warranty): WarrantyGroup => {
    const isIts = ({ warrantyId }: ProductDocument | ProductLink) => warrantyId === warranty.id;
    return { warranty, documents: documents.filter(isIts), links: links.filter(isIts) };
  });
  const isPlain = (group: WarrantyGroup) =>
    warrantyLabel(group.warranty) === undefined &&
    group.warranty.covers === undefined &&
    group.warranty.contact === undefined &&
    group.documents.length + group.links.length === 0;
  return groups.length > 1 || !groups.every(isPlain) ? groups : [];
}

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
  { warranties, purchasedOn }: AnyProduct,
  today: CalendarDate,
): WarrantyState | undefined {
  const states = warranties
    .map((warranty) => warrantyExpiry(warranty, purchasedOn))
    .filter((expiresOn) => expiresOn !== undefined)
    .sort()
    .map((expiresOn) => warrantyState(expiresOn, today));
  return states.find(({ phase }) => phase !== 'expired') ?? states.at(-1);
}
