import {
  accepts,
  type CalendarDate,
  type Fill,
  type FillInput,
  fillsOf,
  fuelIntervals,
  kindOf,
  literPrice,
  MAX_LITERS,
  MAX_ODOMETER,
  MAX_PURCHASE_NOTE_LENGTH,
  MAX_SHOP_LENGTH,
  MIN_QUANTITY,
  nameKey,
  type NewerProduct,
  odometerMismatch,
  type OdometerReading,
  oneLine,
  parseCalendarDate,
  type Product,
  steadyReadings,
} from '@torisetsu/domain/library';
import { parseCount, textOf } from './care-input.ts';
import { parsePrice } from './price.ts';
import { parseLiters } from './vehicle-input.ts';

// 給油の入力と、燃費の欄に出すもの (docs/care.md の「給油」)

type AnyProduct = Product | NewerProduct;

export const hasFuel = (product: Pick<AnyProduct, 'kind'>): boolean =>
  accepts(kindOf(product), 'fuel');

/** 給油の入力。満タンかのほかは、文字列のまま持つ */
export interface FillFields {
  readonly on: string;
  readonly price: string;
  readonly quantity: string;
  readonly odometer: string;
  readonly isFull: boolean;
  readonly shop: string;
  readonly note: string;
}

/** 「給油した」を開いたときに入れておくもの。額と量は毎回違うので、前の値を入れない */
export const newFillFields = (today: CalendarDate): FillFields => ({
  ...{ on: today, price: '', quantity: '', odometer: '' },
  ...{ isFull: true, shop: '', note: '' },
});

export const fillFields = (fill: Fill): FillFields => ({
  on: fill.on,
  price: textOf(fill.price),
  quantity: textOf(fill.quantity),
  odometer: textOf(fill.odometer),
  isFull: !fill.partial,
  shop: fill.shop ?? '',
  note: fill.note ?? '',
});

const isLiters = (quantity: number | undefined): quantity is number =>
  quantity !== undefined && quantity >= MIN_QUANTITY && quantity <= MAX_LITERS;

const PARSERS = {
  price: parsePrice,
  quantity: (text: string) => {
    const quantity = parseLiters(text);
    return isLiters(quantity) ? quantity : undefined;
  },
  odometer: (text: string) => parseCount(text, MAX_ODOMETER),
} as const;

/** 直していなければ、前の値をそのまま返す。範囲を外れた値も、ほかの欄を直しただけでは断らない */
function numberOf(
  name: keyof typeof PARSERS,
  input: FillFields,
  seen: Fill | undefined,
): number | undefined {
  const before = seen?.[name];
  return before !== undefined && input[name] === textOf(before)
    ? before
    : PARSERS[name](input[name]);
}

/**
 * 決まりに合わない、はじめの欄。額と走行距離は空でよい。量は、燃費も値段も出せなくなるので、足すときは要る
 * @param seen 直す前の記録。足すときは渡さない。前から入っている値は、断らずに残す
 */
export function fillMistake(
  input: FillFields,
  today: CalendarDate,
  seen?: Fill,
): Exclude<keyof FillFields, 'isFull'> | null {
  const on = parseCalendarDate(input.on);
  if (!on || (on > today && on !== seen?.on)) return 'on';
  const isBlankAllowed = seen !== undefined && seen.quantity === undefined;
  for (const name of ['quantity', 'price', 'odometer'] as const) {
    const isBlank = input[name].trim() === '';
    if (isBlank && (name !== 'quantity' || isBlankAllowed)) continue;
    if (numberOf(name, input, seen) === undefined) return name;
  }
  const isLong = (text: string, length: number, before = '') =>
    text.trim().length > length && text.trim() !== before.trim();
  if (isLong(input.shop, MAX_SHOP_LENGTH, seen?.shop)) return 'shop';
  return isLong(input.note, MAX_PURCHASE_NOTE_LENGTH, seen?.note) ? 'note' : null;
}

/** @returns 決まりに合わなければ null */
export function toFillInput(
  id: string,
  input: FillFields,
  today: CalendarDate,
  seen?: Fill,
): FillInput | null {
  const on = parseCalendarDate(input.on);
  if (!on || fillMistake(input, today, seen) !== null) return null;
  return {
    ...{ id, on, partial: !input.isFull },
    price: numberOf('price', input, seen),
    quantity: numberOf('quantity', input, seen),
    odometer: numberOf('odometer', input, seen),
    ...{ shop: input.shop.trim(), note: input.note.trim() },
  };
}

/** 入れようとしている走行距離と、つじつまの合わない記録。直していなければ、確かめない */
export function fillMismatch(
  product: AnyProduct,
  input: FillFields,
  seen?: Fill,
): OdometerReading | undefined {
  const [on, odometer] = [parseCalendarDate(input.on), numberOf('odometer', input, seen)];
  if (!on || odometer === undefined) return undefined;
  if (seen && on === seen.on && odometer === seen.odometer) return undefined;
  return odometerMismatch(product, { on, odometer, id: seen?.id });
}

/** 「給油した」を押す人に見せていたもの。変わっていたら、2 回目として足さずに断る。まとめた分も見る */
export type SeenFuel = Pick<Product, 'fuel' | 'fuelYears' | 'fuelFolded'>;
export const seenFuel = ({ fuel, fuelYears, fuelFolded }: SeenFuel): SeenFuel => ({
  ...(fuel && { fuel }),
  ...(fuelYears && { fuelYears }),
  ...(fuelFolded && { fuelFolded }),
});

const filledBy = (product: AnyProduct, today: CalendarDate): Fill[] =>
  fillsOf(product).filter(({ on }) => on <= today);

/** 今日までの、最後の給油 */
export const lastFill = (product: AnyProduct, today: CalendarDate): Fill | undefined =>
  filledBy(product, today).at(-1);

/** この車で前に入れた給油の店。新しい順。書き方だけが違うものは、新しいほうだけ */
export function shopsOf(product: AnyProduct): readonly string[] {
  const shops = new Map<string, string>();
  for (const { shop = '' } of fillsOf(product).reverse()) {
    const name = oneLine(shop).trim();
    if (name !== '' && !shops.has(nameKey(name))) shops.set(nameKey(name), name);
  }
  return [...shops.values()];
}

/** 直近の 1 L の値段と、その日 */
export function latestLiterPrice(
  product: AnyProduct,
  today: CalendarDate,
): { readonly on: CalendarDate; readonly amount: number } | undefined {
  return filledBy(product, today)
    .flatMap((fill) => {
      const amount = literPrice(fill);
      return amount === undefined ? [] : [{ on: fill.on, amount }];
    })
    .at(-1);
}

/**
 * 燃費を出すのに、あと要るもの。出ていれば null
 * - `one-more`: 走行距離の入った満タンの記録が、あと 1 回
 * - `two-more`: 同じく、あと 2 回
 * - `mismatch`: いちばん新しい満タンの走行距離が、ほかの記録とつじつまが合わない
 */
export function economyNeed(
  product: AnyProduct,
  today: CalendarDate,
): 'one-more' | 'two-more' | 'mismatch' | null {
  if (fuelIntervals(product, today).length > 0) return null;
  const fills = filledBy(product, today);
  const index = fills.findLastIndex(({ partial }) => !partial);
  const start = fills[index];
  if (start?.odometer === undefined) return 'two-more';
  const { id, on, odometer } = start;
  const steady = steadyReadings(product, today);
  const isSteady = steady.some((reading) => reading.on === on && reading.odometer === odometer);
  // ほかの記録のどれとも並ばないなら、この距離のほうが打ちまちがいかもしれない
  const isAlone = steady.length === 1 && odometerMismatch(product, { id, on, odometer });
  if (!isSteady || isAlone) return 'mismatch';
  // 満タンの後に量の欠けた給油があると、次の満タンまでの燃費は出ない
  return fills.slice(index + 1).every(({ quantity }) => isLiters(quantity))
    ? 'one-more'
    : 'two-more';
}
