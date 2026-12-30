import {
  addTrade,
  averageSen,
  type CalendarDate,
  type HeldLot,
  heldLot,
  heldLots,
  isBarCount,
  isDollar,
  isGold,
  isHolding,
  isKnownFormat,
  isSplitTaken,
  isTradeKind,
  oneLine,
  type Lot,
  parseCalendarDate,
  type NewerProduct,
  type Product,
  replaceTrade,
  SPLIT_ORIGIN,
  splitSourceOf,
  type Trade,
  type TradeInput,
  type TradeKind,
  type TradeProblem,
  tradeRows,
  type TradeSum,
} from '@torisetsu/domain/library';
import { isUsdSen, type UsdRate } from '@torisetsu/domain/rates';
import { currencyIn, readUsdRate } from './asset-input.ts';
import { parseDecimal, parseUnitPrice, usdRateText } from './price.ts';
import { type RateEntry, shownRate, type ShownRate } from './rate-input.ts';

// 売買の記録の入力と、履歴 (docs/assets.md の「売買の記録」)。計算は domain の `holding.ts`

/** `price` は、買った・売ったときの値段か、実際の数に合わせるときの、平均の買値 */
export type TradeFields = Readonly<Record<'on' | 'quantity' | 'price', string>> & {
  readonly kind: TradeKind;
  /** その日の、1 ドルの円。ドル建てだけ */
  readonly usdRate: RateEntry;
};

export const TRADE_NAMES: Record<TradeKind, string> = {
  buy: '買い増した',
  sell: '一部を売った',
  adjust: '実際の数に合わせる',
};

/** したこと。積立と再投資でできたものは、それと分かるようにする */
export const tradeName = ({
  kind,
  from,
}: Pick<Trade, 'kind'> & { readonly from?: string | undefined }): string =>
  from === 'plan' && kind === 'buy'
    ? '積立で買った'
    : from === 'reinvest' && kind === 'buy'
      ? '分配金を再投資した'
      : isTradeKind(kind)
        ? TRADE_NAMES[kind]
        : oneLine(kind);

/** 1 つの持ち分と、その売買。足すまでに変わっていないかを比べる */
export interface SeenTrades {
  readonly lot: Lot;
  readonly trades: readonly Trade[];
  readonly sums: readonly TradeSum[];
}

export function seenTrades(
  { lots = [], trades = [], tradeSums = [] }: Pick<Product, 'lots' | 'trades' | 'tradeSums'>,
  lotId: string,
): SeenTrades | undefined {
  const lot = lots.find(({ id }) => id === lotId);
  return (
    lot && {
      lot,
      trades: trades.filter((trade) => trade.lotId === lotId),
      sums: tradeSums.filter((sum) => sum.lotId === lotId),
    }
  );
}

/** この版で直せる売買か。精錬分割に出した分は、分割を取り消して戻す */
export const canEditTrade = (product: Pick<Product, 'lots'>, trade: Trade): boolean =>
  isTradeKind(trade.kind) && !isSplitTaken(product, trade);

const textOf = (value: number | undefined): string => (value === undefined ? '' : String(value));

export const tradeFields = (trade: Trade | undefined, today: CalendarDate): TradeFields => ({
  kind: trade && isTradeKind(trade.kind) ? trade.kind : 'buy',
  on: trade?.on ?? today,
  quantity: textOf(trade?.quantity),
  price: textOf(trade?.kind === 'adjust' ? trade.cost : trade?.price),
  usdRate: 'kept',
});

/** 欄に出ているレートを、入れたものとして保存する形にする */
export const withShownTradeRate = (
  fields: TradeFields,
  before: Trade | undefined,
  rates: readonly UsdRate[],
  seen: SeenProduct,
): TradeFields => ({
  ...fields,
  usdRate: { text: shownTradeRate(fields, before, rates, seen).text },
});

/** 足す持ち分と、そのときの銘柄 */
export interface SeenProduct {
  readonly product: Pick<Product, 'asset' | 'lots' | 'trades' | 'tradeSums'>;
  readonly lot: Lot;
}

/**
 * レートの欄に出すもの。実際の数に合わせるときは、その日のレートでなく、平均の買値と組の平均なので、日付からは入れない。
 * いままでの平均が分かれば、それを入れておく。後の売買があれば、合わせる日の平均とは違うので、空にする
 */
export function shownTradeRate(
  { kind, on, usdRate }: TradeFields,
  before: Trade | undefined,
  rates: readonly UsdRate[],
  { product, lot }: SeenProduct,
): ShownRate {
  if (kind !== 'adjust') {
    return shownRate(usdRate, on, before && { on: before.on, usdSen: before.usdSen }, rates);
  }
  if (typeof usdRate === 'object') return { text: usdRate.text, found: undefined };
  const { trades = [], tradeSums = [] } = product;
  const isLast =
    !trades.some((trade) => trade.lotId === lot.id && trade.on > on) &&
    !tradeSums.some((sum) => sum.lotId === lot.id && sum.to > on);
  const sen = before ? before.usdSen : isLast ? averageSen(heldLot(product, lot)) : undefined;
  return { text: sen === undefined ? '' : usdRateText(sen), found: undefined };
}

export type TradeMistake = 'on' | 'quantity' | 'price' | 'usdRate';

/** @returns 決まりに合わなければ、直してもらう欄。触っていない欄は、範囲を外れた値でも残す */
export function toTrade(
  { id, lotId }: Pick<Trade, 'id' | 'lotId'>,
  { kind, usdRate, ...fields }: TradeFields,
  { asset }: Pick<Product, 'asset'>,
  today: CalendarDate,
  before?: Trade,
): TradeInput | TradeMistake {
  const shown = tradeFields(before, today);
  const on = parseCalendarDate(fields.on);
  if (!on || (on > today && on !== before?.on)) return 'on';
  const entered = parseDecimal(fields.quantity);
  const isCount = isGold(asset) ? isBarCount(entered) : isHolding(entered);
  const quantity =
    before && fields.quantity === shown.quantity ? before.quantity : isCount ? entered : undefined;
  if (quantity === undefined) return 'quantity';
  const isSame = before && fields.price === shown.price;
  const price = isSame
    ? (before.price ?? before.cost)
    : fields.price.trim() === ''
      ? undefined
      : (parseUnitPrice(fields.price, currencyIn(asset)) ?? null);
  if (price === null) return 'price';
  // 値段が分からなければ、レートは使わない
  const usdSen =
    isDollar(asset) && price !== undefined ? readUsdRate(usdRate, before?.usdSen) : undefined;
  if (usdSen === null) return 'usdRate';
  return {
    ...{ id, lotId, on, kind, quantity },
    ...(price !== undefined && (kind === 'adjust' ? { cost: price } : { price })),
    ...(usdSen !== undefined && { usdSen }),
    ...(before?.from !== undefined && { from: before.from }),
  };
}

export interface TradePreview {
  readonly lot: HeldLot;
  /** 売ったときの、平均の買値との差 (円) */
  readonly gain: number | undefined;
  /** ドル建てだけ。ドルでの差 (セント) */
  readonly dollarGain: number | undefined;
}

/** 保存した後の、数と平均の買値。断られるものなら、その理由 */
export function previewTrade(
  shown: Product | NewerProduct,
  trade: TradeInput,
  isNew: boolean,
): TradePreview | TradeProblem | undefined {
  if (!isKnownFormat(shown)) return undefined;
  const after = (isNew ? addTrade : replaceTrade)(shown, trade, shown.editedAt);
  if (typeof after === 'string') return after;
  const lot = after.lots?.find(({ id }) => id === trade.lotId);
  if (!lot) return 'changed';
  const row = tradeRows(after, lot).find(
    ({ item }) => 'trade' in item && item.trade.id === trade.id,
  );
  return { lot: heldLot(after, lot), gain: row?.gain, dollarGain: row?.dollarGain };
}

/**
 * 円の買った額が分からない持ち分で、レートを入れると直る所。古い順の、はじめの 1 つ
 * @returns 直す売買の ID か、始まりの持ち分なら `lot`。まとめた合計の中なら `adjust` で、実際の数に合わせて直す。なければ undefined
 */
export function unratedAt(
  product: Pick<Product, 'asset' | 'lots' | 'trades' | 'tradeSums'>,
  lot: Lot,
): 'lot' | 'adjust' | { readonly tradeId: string } | undefined {
  const isRated = (sen: number | undefined) => sen !== undefined && isUsdSen(sen);
  let first: ReturnType<typeof unratedAt> =
    lot.cost !== undefined && !isRated(lot.usdSen) ? 'lot' : undefined;
  for (const { item, quantity } of tradeRows(product, lot).reverse()) {
    if ('sum' in item) {
      if (item.sum.kind === 'buy' && (item.sum.unrated ?? 0) > 0) first ??= 'adjust';
    } else {
      const { id, kind, price, cost, usdSen } = item.trade;
      const isUnrated = !isRated(usdSen);
      if (kind === 'adjust' && cost !== undefined) {
        first = isUnrated ? { tradeId: id } : undefined;
      } else if (kind === 'buy' && price !== undefined && isUnrated) {
        first ??= { tradeId: id };
      }
    }
    // 全部売れば、前の買値は残らない
    if (quantity === 0) first = undefined;
  }
  return first;
}

export interface TradeMark {
  readonly on: CalendarDate;
  readonly kind: 'buy' | 'sell';
}

/** 値段のグラフに付ける、買った日と売った日の印。精錬分割は、売り買いではない */
export function tradeMarks(
  product: Pick<Product, 'asset' | 'lots' | 'trades' | 'tradeSums'>,
): TradeMark[] {
  const { trades = [] } = product;
  const marks: TradeMark[] = [
    ...heldLots(product).flatMap(({ id, boughtOn }): TradeMark[] =>
      boughtOn && !splitSourceOf(product, id) ? [{ on: boughtOn, kind: 'buy' }] : [],
    ),
    ...trades.flatMap(({ on, kind, from }): TradeMark[] =>
      (kind === 'buy' || kind === 'sell') && from !== SPLIT_ORIGIN ? [{ on, kind }] : [],
    ),
  ];
  // 同じ日に何度買っても、印は 1 つ
  const found = new Map(marks.map((mark) => [`${mark.on} ${mark.kind}`, mark]));
  return [...found.values()].sort((a, b) => (a.on < b.on ? -1 : 1));
}
