import {
  accepts,
  type CalendarDate,
  isEqual,
  kindOf,
  MAX_PURCHASE_NOTE_LENGTH,
  MAX_QUANTITY,
  MAX_SHOP_LENGTH,
  MAX_UNIT_LENGTH,
  MIN_QUANTITY,
  type NewerProduct,
  parseCalendarDate,
  type PriceRise,
  priceRise,
  type Product,
  type Purchase,
  type PurchaseInput,
  purchasesOf,
  type Standard,
  type UnitPrice,
  unitPriceOf,
} from '@torisetsu/domain/library';
import { parsePrice } from './price.ts';

// 消耗品の、標準の量と買った記録の入力 (docs/supplies.md)

type AnyProduct = Product | NewerProduct;

export const isSupply = (product: Pick<AnyProduct, 'kind'>): boolean =>
  accepts(kindOf(product), 'purchases');

/** 量と単位。どちらも文字列のまま持つ */
export interface QuantityInput {
  readonly quantity: string;
  readonly unit: string;
}

/** 買った記録の入力 */
export interface PurchaseFields extends QuantityInput {
  readonly on: string;
  readonly price: string;
  readonly shop: string;
  readonly note: string;
}

/** 全角の数字と、3 桁ごとのカンマも読む。範囲を外れたものと、数でないものは undefined */
export function parseQuantity(text: string): number | undefined {
  const [digits] =
    /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.exec(text.normalize('NFKC').trim()) ?? [];
  const quantity = Number(digits?.replaceAll(',', ''));
  return isQuantity(quantity) ? quantity : undefined;
}

const isQuantity = (quantity: number): boolean =>
  quantity >= MIN_QUANTITY && quantity <= MAX_QUANTITY;

const textOf = (value: number | undefined): string => (value === undefined ? '' : String(value));

/** 直していなければ、前の値をそのまま返す。範囲を外れた値も、ほかの欄を直しただけでは断らない */
const keptOr = (
  text: string,
  before: number | undefined,
  parse: (text: string) => number | undefined,
): number | undefined => (before !== undefined && text === textOf(before) ? before : parse(text));

export const quantityInput = (standard: Partial<Standard> | undefined): QuantityInput => ({
  quantity: textOf(standard?.quantity),
  unit: standard?.unit ?? '',
});

/** 量と単位の、直してもらう欄。量のない単位だけは残せない */
export function quantityMistake(
  { quantity, unit }: QuantityInput,
  before?: Partial<Standard>,
): 'quantity' | 'unit' | null {
  const isBlank = quantity.trim() === '';
  if (!isBlank && keptOr(quantity, before?.quantity, parseQuantity) === undefined) {
    return 'quantity';
  }
  const isKept = unit.trim() === (before?.unit ?? '').trim();
  if (isBlank && unit.trim() !== '')
    return isKept && before?.quantity === undefined ? null : 'unit';
  return isKept || unit.trim().length <= MAX_UNIT_LENGTH ? null : 'unit';
}

/**
 * 標準の量。空なら undefined
 * @returns 決まりに合わなければ null
 */
export function toStandard(
  input: QuantityInput,
  before: Standard | undefined,
): Standard | null | undefined {
  if (quantityMistake(input, before) !== null) return null;
  const quantity = keptOr(input.quantity, before?.quantity, parseQuantity);
  return quantity === undefined ? undefined : { quantity, unit: input.unit.trim() };
}

/** 記録に入っている、使える標準の量 */
export const standardOf = ({ standard }: Pick<AnyProduct, 'standard'>): Standard | undefined =>
  standard && isQuantity(standard.quantity) ? standard : undefined;

/** 今日までに、最後に買った記録 */
export const lastPurchase = (
  product: Pick<AnyProduct, 'purchases'>,
  today: CalendarDate,
): Purchase | undefined =>
  purchasesOf(product)
    .filter(({ on }) => on <= today)
    .at(-1);

/**
 * 「買った」を開いたときに入れておくもの。量は標準の量で、なければ前と同じ。
 * 金額は、同じ量を買ったときのものだけにする。まとめて買った額を 1 つ分として入れると、単価が狂うため
 */
export function boughtFields(product: AnyProduct, today: CalendarDate): PurchaseFields {
  const offered = quantityInput(standardOf(product) ?? lastPurchase(product, today));
  // ほかの経路で入った、決まりを外れた量と単位は、入れておくと断られるので空にする
  const amount = quantityMistake(offered) === null ? offered : quantityInput(undefined);
  const same = purchasesOf(product)
    .filter(({ on }) => on <= today)
    .filter((purchase) => isEqual(quantityInput(purchase), amount))
    .at(-1);
  const price = textOf(same?.price);
  return {
    ...{ on: today, ...amount, shop: '', note: '' },
    price: parsePrice(price) === undefined ? '' : price,
  };
}

export const purchaseFields = (purchase: Purchase): PurchaseFields => ({
  ...quantityInput(purchase),
  on: purchase.on,
  price: textOf(purchase.price),
  shop: purchase.shop ?? '',
  note: purchase.note ?? '',
});

/**
 * 入れておいた量だけを消したら、残った単位も消したものとみなす。書き換えた単位は残し、断る
 * @param start 開いたときに入れておいたもの
 */
export const withoutLeftUnit = (input: PurchaseFields, start: PurchaseFields): PurchaseFields =>
  start.quantity !== '' && input.quantity.trim() === '' && input.unit.trim() === start.unit.trim()
    ? { ...input, unit: '' }
    : input;

/**
 * 決まりに合わない、はじめの欄
 * @param seen 直す前の記録。足すときは渡さない。前から入っている値は、断らずに残す
 */
export function purchaseMistake(
  input: PurchaseFields,
  today: CalendarDate,
  seen?: Purchase,
): keyof PurchaseFields | null {
  const on = parseCalendarDate(input.on);
  if (!on || (on > today && on !== seen?.on)) return 'on';
  const isKeptBlank = seen !== undefined && seen.price === undefined && input.price.trim() === '';
  if (!isKeptBlank && keptOr(input.price, seen?.price, parsePrice) === undefined) return 'price';
  const isLong = (text: string, length: number, before = '') =>
    text.trim().length > length && text.trim() !== before.trim();
  return (
    quantityMistake(input, seen) ??
    (isLong(input.shop, MAX_SHOP_LENGTH, seen?.shop)
      ? 'shop'
      : isLong(input.note, MAX_PURCHASE_NOTE_LENGTH, seen?.note)
        ? 'note'
        : null)
  );
}

/** @returns 決まりに合わなければ null */
export function toPurchaseInput(
  id: string,
  input: PurchaseFields,
  today: CalendarDate,
  seen?: Purchase,
): PurchaseInput | null {
  const on = parseCalendarDate(input.on);
  if (!on || purchaseMistake(input, today, seen) !== null) return null;
  const quantity = keptOr(input.quantity, seen?.quantity, parseQuantity);
  return {
    ...{ id, on, quantity },
    price: keptOr(input.price, seen?.price, parsePrice),
    // 量を空にして足すときは、単位も標準のものに任せる
    unit: quantity === undefined && !seen ? undefined : input.unit.trim(),
    shop: input.shop.trim(),
    note: input.note.trim(),
  };
}

/** 「買った」を押す人に見せていたもの。変わっていたら、2 回目として足さずに断る */
export interface SeenPurchases {
  readonly standard: Standard | undefined;
  readonly purchases: readonly Purchase[];
}
export const seenPurchases = ({
  standard,
  purchases = [],
}: Pick<AnyProduct, 'standard' | 'purchases'>): SeenPurchases => ({ standard, purchases });

/** 値上がりと、何についての単価か */
export interface ListedRise extends PriceRise {
  /** 比べた、直近の記録 */
  readonly purchase: Purchase;
}

export function listedRise(product: AnyProduct, today: CalendarDate): ListedRise | undefined {
  const rise = priceRise(product, today);
  const purchase =
    rise &&
    purchasesOf(product)
      .filter((each) => each.on <= today && unitPriceOf(each) !== undefined)
      .at(-1);
  return purchase && { ...rise, purchase };
}

/** 量 1 つ分の額。量が 1 か、入っていなければ、払った額と同じなので undefined */
export const shownUnitPrice = (purchase: Purchase): UnitPrice | undefined =>
  purchase.quantity === undefined || purchase.quantity === 1 ? undefined : unitPriceOf(purchase);
