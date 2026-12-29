import { markItemChecked } from './agent-mark.ts';
import {
  initialPer,
  isBarCount,
  isBarWeight,
  isGold,
  isHolding,
  isKnownAssetType,
  isKnownWrapper,
  isUnitPrice,
  perOf,
  totalWeight,
} from './asset.ts';
import type { CalendarDate } from './calendar-date.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { isPrice } from './estimate.ts';
import { itemKey, quoteKey } from './items.ts';
import { accepts, kindOf } from './kinds.ts';
import { oneLine } from './links.ts';
import {
  type Asset,
  type AssetProfile,
  type Lot,
  MAX_ASSET_TEXT_LENGTH,
  MAX_LOTS,
  MAX_PROFILE_LENGTH,
  type Product,
  type Quote,
  type Split,
} from './product.ts';
import { quotesWithin } from './quote-limit.ts';
import { fits, sized } from './record-input.ts';

// 資産の、銘柄のこと・持ち分・値段を、足す・直す・消す (docs/assets.md)。知らない項目は残し、
// 前から入っている範囲を外れた値は、断らない

type InputOf<T, Required extends keyof T> = Pick<T, Required> & {
  readonly [Name in Exclude<keyof T, Required>]?: T[Name] | undefined;
};
/** 省いた項目と、空の文字列は、なくす。会社のことは `withProfile`、高配当の印と配当性向は `dividend-record.ts` で変える */
export type AssetInput = InputOf<
  Omit<Asset, 'per' | 'profile' | 'highDividend' | 'payoutRatio' | 'dividendsCheckedAt'>,
  'type'
>;
export type SplitInput = InputOf<Split, 'on' | 'weight' | 'quantity'>;
/** `split` を省いたら、前のものを残す。分割をやめるのは `undoSplit` */
export type LotInput = InputOf<Omit<Lot, 'split'>, 'id' | 'quantity'> & {
  readonly split?: SplitInput | undefined;
};

export type AssetProblem =
  /** 種類か、値の決まりに合わない */
  | 'invalid'
  /** 足す ID がもうあるか、直すものがない */
  | 'changed'
  /** 持ち分の数の上限 */
  | 'too-many'
  /** 値段がいっぱいで、足しても、すぐに間引かれる古い日付 */
  | 'too-old'
  /** 記録の大きさの上限を超える */
  | 'too-large';

const ASSET_TEXTS = ['code', 'sector', 'region', 'purity'] as const;

/**
 * 種類を替えると、入っている数と値段の意味が変わるか。株の数は、金の本数にも、投資信託の口数にもならない。
 * 持ち分も値段も配当もなければ、自由に替えられる
 */
export const canChangeType = (
  {
    asset,
    lots = [],
    quotes = [],
    dividends = [],
    dividendLog = [],
  }: Pick<Product, 'asset' | 'lots' | 'quotes' | 'dividends' | 'dividendLog'>,
  type: string,
): boolean =>
  !asset ||
  asset.type === type ||
  [lots, quotes, ...(isGold(asset) ? [] : [dividends, dividendLog])].every(
    (list) => list.length === 0,
  ) ||
  (!isGold(asset) && !isGold({ type }) && perOf(asset) === initialPer(type));

/** 銘柄のことを入れるか替える */
export function withAsset(
  product: Product,
  input: AssetInput,
  now: number,
): Product | 'invalid' | 'too-large' {
  const { asset: before } = product;
  const { type } = input;
  const isKept = type === before?.type;
  if (!accepts(kindOf(product), 'asset') || !canChangeType(product, type)) return 'invalid';
  if (!isKept && !isKnownAssetType(type)) return 'invalid';
  const texts = ASSET_TEXTS.map((name) => [name, lineOf(input[name])] as const);
  if (texts.some(([name, text]) => !fits(text, MAX_ASSET_TEXT_LENGTH, before?.[name]))) {
    return 'invalid';
  }
  const per = initialPer(type);
  const asset = {
    ...without(before ?? {}, [...ASSET_TEXTS, ...(isKept ? [] : ['per'])]),
    type,
    ...(!isKept && per !== 1 && { per }),
    ...Object.fromEntries(texts.filter(([, text]) => text !== '')),
  };
  return sized(product, { ...markItemChecked(product, 'asset'), asset, editedAt: now });
}

/** 会社のことを替える。空にすると、なくす */
export function withProfile(
  product: Product,
  { text: given, on }: AssetProfile,
  now: number,
): Product | 'invalid' | 'too-large' {
  const { asset } = product;
  const text = given.trim();
  if (!asset || !fits(text, MAX_PROFILE_LENGTH, asset.profile?.text)) return 'invalid';
  return sized(product, {
    ...markItemChecked(product, 'asset'),
    asset: {
      ...without(asset, ['profile']),
      ...(text !== '' && { profile: { ...asset.profile, text, on } }),
    },
    editedAt: now,
  });
}

export function addLot(product: Product, input: LotInput, now: number): Product | AssetProblem {
  const { lots = [] } = product;
  if (!accepts(kindOf(product), 'asset')) return 'invalid';
  if (lots.some(({ id }) => id === input.id)) return 'changed';
  if (lots.length >= MAX_LOTS) return 'too-many';
  const lot = toLot(product, input, undefined);
  return lot ? sized(product, withLots(product, [...lots, lot], now)) : 'invalid';
}

export function replaceLot(product: Product, input: LotInput, now: number): Product | AssetProblem {
  const { lots = [] } = product;
  const found = lots.find(({ id }) => id === input.id);
  if (!found) return 'changed';
  const lot = toLot(product, input, found);
  if (!lot) return 'invalid';
  const replaced = { ...without(found, LOT_FIELDS), ...lot };
  return sized(
    product,
    withLots(
      markLot(product, found.id),
      lots.map((each) => (each === found ? replaced : each)),
      now,
    ),
  );
}

export const removeLot = (product: Product, id: string, now: number): Product =>
  withLots(
    markLot(product, id),
    (product.lots ?? []).filter((lot) => lot.id !== id),
    now,
  );

/** 精錬分割の入力 */
export interface SplitPlan extends Pick<SplitInput, 'on' | 'shop' | 'fee'> {
  /** 分割するバーの持ち分 */
  readonly id: string;
  /** 分割する本数 */
  readonly count: number;
  /** 受け取った 1 本の重さ (g) と、本数 */
  readonly weight: number;
  readonly into: number;
}

/**
 * 一部を分割してできる持ち分の ID。乱数にせず、元の持ち分と、分割する前の本数で決める。2 台で同じ分割を
 * 入れたときに、別々の持ち分として両方が残り、金が増えるのを防ぐ。中身が違えば、重なりとして選んでもらう
 */
function splitIdOf(lots: readonly Lot[], { id, quantity }: Lot): string {
  for (let turn = 0; ; turn += 1) {
    const found = shortHash(`${id} ${String(quantity)} ${String(turn)}`);
    if (!lots.some((lot) => lot.id === found)) return found;
  }
}

/** `careId` と同じ長さの、16 進の 12 文字 (FNV-1a)。1 つの記録の中で重ならなければよく、秘密には使わない */
export function shortHash(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const letter of text) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(letter.codePointAt(0) ?? 0)) * 0x100000001b3n);
  }
  return BigInt.asUintN(48, hash ^ (hash >> 48n))
    .toString(16)
    .padStart(12, '0');
}

/**
 * 精錬分割。買った日・買値・店は、分割する前のものを引き継ぐ。一部の本数だけなら、元の本数を減らして、
 * 分割した分を新しい持ち分にする。全部なら、同じ持ち分のまま替える。元を消して足すと、ほかの端末で元を
 * 直していたときに、分割の前と後の両方が残るため
 */
export function splitLot(
  product: Product,
  { id, count, weight, into, ...rest }: SplitPlan,
  now: number,
): Product | AssetProblem {
  const { lots = [] } = product;
  const found = lots.find((lot) => lot.id === id);
  if (!found || found.split) return 'changed';
  if (!isGold(product.asset) || !isBarWeight(found.weight)) return 'invalid';
  if (!isBarCount(count) || count > found.quantity) return 'invalid';
  const isWhole = count === found.quantity;
  if (!isWhole && lots.length >= MAX_LOTS) return 'too-many';
  const split = toSplit(
    { ...rest, weight: found.weight, quantity: count, into },
    { weight, quantity: into },
    undefined,
  );
  if (!split) return 'invalid';
  const received = {
    ...found,
    id: isWhole ? id : splitIdOf(lots, found),
    weight,
    quantity: into,
    split,
  };
  const next = lots.flatMap((lot) => {
    if (lot !== found) return [lot];
    return isWhole ? [received] : [{ ...lot, quantity: lot.quantity - count }, received];
  });
  return sized(product, withLots(markLot(product, id), next, now));
}

/**
 * 入れ間違えた精錬分割を取り消し、分割する前のバーに戻す。分割しなかった残りがそのままあれば、
 * 本数をそちらに足す
 */
export function undoSplit(product: Product, id: string, now: number): Product | AssetProblem {
  const { lots = [] } = product;
  const found = lots.find((lot) => lot.id === id);
  if (!found?.split) return 'changed';
  const restored = beforeSplit(found, found.split);
  const { quantity } = restored;
  const rest = lots.find((lot) => lot !== found && isSameBar(lot, restored));
  const next = rest
    ? lots.flatMap((lot) =>
        lot === found ? [] : [lot === rest ? { ...lot, quantity: lot.quantity + quantity } : lot],
      )
    : lots.map((lot) => (lot === found ? restored : lot));
  return sized(
    product,
    withLots(rest ? markLot(markLot(product, rest.id), id) : markLot(product, id), next, now),
  );
}

const beforeSplit = (lot: Lot, { weight, quantity }: Split): Lot => ({
  ...without(lot, ['split']),
  weight,
  quantity,
});

/** なくなった持ち分が、分割の取り消しで、残りの本数に戻されたものか */
export function isUndone(lot: Lot, before: readonly Lot[], after: readonly Lot[]): boolean {
  if (!lot.split) return false;
  const restored = beforeSplit(lot, lot.split);
  return after.some((rest) => {
    const found = before.find(({ id }) => id === rest.id);
    return found && isSameBar(rest, restored) && rest.quantity > found.quantity;
  });
}

/** 本数のほかは、すべて同じか */
const isSameBar = (a: Lot, b: Lot): boolean =>
  isEqual(without(a, ['id', 'quantity']), without(b, ['id', 'quantity']));

/**
 * 値段を入れる。同じ日のものがあれば、置き換える
 * @param before 日付を直すときの、前の日付。その日のものは外す
 */
export function setQuote(
  product: Product,
  quote: Quote,
  now: number,
  before?: CalendarDate,
): Product | AssetProblem {
  const { quotes = [] } = product;
  if (!accepts(kindOf(product), 'asset')) return 'invalid';
  const source = quotes.find(({ on }) => on === (before ?? quote.on));
  if (before !== undefined && !source) return 'changed';
  if (!isUnitPrice(quote.price) && quote.price !== source?.price) return 'invalid';
  const replaced = { ...source, ...quote };
  const others = quotes.filter(({ on }) => on !== quote.on && on !== before);
  const kept = quotesWithin([...others, replaced], product);
  if (!kept.includes(replaced)) return 'too-old';
  const marked = quotes
    .filter((each) => !kept.includes(each))
    .reduce((each, gone) => markItemChecked(each, quoteKey(gone)), product);
  return sized(product, withQuotes(marked, kept, now));
}

export const removeQuote = (product: Product, on: CalendarDate, now: number): Product =>
  withQuotes(
    markItemChecked(product, quoteKey({ on })),
    (product.quotes ?? []).filter((quote) => quote.on !== on),
    now,
  );

const lineOf = (text: string | undefined): string => oneLine(text ?? '').trim();

const LOT_TEXTS = ['holder', 'account', 'shop'] as const;
const LOT_FIELDS = [...LOT_TEXTS, ...(['wrapper', 'weight', 'cost', 'boughtOn', 'split'] as const)];

/** @returns 決まりに合わなければ undefined */
function toLot(product: Product, input: LotInput, found: Lot | undefined): Lot | undefined {
  const { id, quantity, wrapper, weight, cost, boughtOn } = input;
  const hasBars = isGold(product.asset);
  const isKept = (name: 'quantity' | 'wrapper' | 'weight' | 'cost') =>
    found !== undefined && input[name] === found[name];
  const texts = LOT_TEXTS.map((name) => [name, lineOf(input[name])] as const);
  if (
    !((hasBars ? isBarCount(quantity) : isHolding(quantity)) || isKept('quantity')) ||
    !((hasBars ? isBarWeight(weight) : weight === undefined) || isKept('weight')) ||
    !(cost === undefined || isUnitPrice(cost) || isKept('cost')) ||
    !(wrapper === undefined || (isKnownWrapper(wrapper) && !hasBars) || isKept('wrapper')) ||
    texts.some(([name, text]) => !fits(text, MAX_ASSET_TEXT_LENGTH, found?.[name]))
  ) {
    return undefined;
  }
  const { split: before } = found ?? {};
  const isMoved = input.split !== undefined || !isKept('quantity') || !isKept('weight');
  const entered = input.split ?? before;
  const split =
    before && entered && isMoved
      ? // 受け取った本数を残していなければ、直す前の本数がそれに当たる
        toSplit({ ...entered, into: entered.into ?? found?.quantity }, { weight, quantity }, before)
      : before;
  // 分割していないものを、分割したことにするのは `splitLot`
  if ((before && !split) || (input.split && !before)) return undefined;
  return {
    ...{ id, quantity },
    ...Object.fromEntries(texts.filter(([, text]) => text !== '')),
    ...(wrapper !== undefined && { wrapper }),
    ...(weight !== undefined && { weight }),
    ...(cost !== undefined && { cost }),
    ...(boughtOn !== undefined && { boughtOn }),
    ...(split && { split }),
  };
}

/**
 * @param after いまの 1 本の重さと、本数
 * @returns 決まりに合わなければ undefined。分けた後が、前より重いものも断る
 */
function toSplit(
  { on, shop: given, fee, weight, quantity, into }: SplitInput,
  after: { readonly weight: number | undefined; readonly quantity: number },
  found: Split | undefined,
): Split | undefined {
  const shop = lineOf(given);
  const received = into ?? after.quantity;
  if (
    !isBarWeight(weight) ||
    !isBarCount(quantity) ||
    !isBarCount(received) ||
    !isBarWeight(after.weight) ||
    after.quantity > received ||
    totalWeight(after.weight, received) > totalWeight(weight, quantity) ||
    !(fee === undefined || isPrice(fee) || fee === found?.fee) ||
    !fits(shop, MAX_ASSET_TEXT_LENGTH, found?.shop)
  ) {
    return undefined;
  }
  return {
    ...without(found ?? {}, ['shop', 'fee']),
    ...{ on, weight, quantity, into: received },
    ...(shop && { shop }),
    ...(fee !== undefined && { fee }),
  };
}

const markLot = (product: Product, id: string): Product =>
  markItemChecked(product, itemKey('lot', id));

/** 1 つもなくなったら、項目ごと外す */
const withLots = (product: Product, lots: readonly Lot[], editedAt: number): Product => ({
  ...without(product, ['lots']),
  ...(lots.length > 0 && { lots }),
  editedAt,
});

const withQuotes = (product: Product, quotes: readonly Quote[], editedAt: number): Product => ({
  ...without(product, ['quotes']),
  ...(quotes.length > 0 && { quotes }),
  editedAt,
});
