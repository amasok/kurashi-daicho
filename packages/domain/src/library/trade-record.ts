import { markItemChecked } from './agent-mark.ts';
import { isBarCount, isGold, isHolding, isUnitPrice } from './asset.ts';
import type { CalendarDate } from './calendar-date.ts';
import { without } from './entries.ts';
import { heldLot, isInside, isTradeKind, type TradeKind, tradeRows } from './holding.ts';
import { itemKey } from './items.ts';
import { accepts, kindOf } from './kinds.ts';
import { type Lot, MAX_HOLDING, type Product, type Trade } from './product.ts';
import { sized } from './record-input.ts';
import { shortHash } from './short-hash.ts';
import { foldedTradeIds, SPLIT_ORIGIN, withinTrades } from './trade-fold.ts';

// 売買の記録を、足す・直す・消す (docs/assets.md の「売買の記録」)。知らない項目は残し、前から入っている範囲を
// 外れた値は、断らない

/** `price` は買った・売ったとき、`cost` は実際の数に合わせるときだけ。省いたら、分からないものとする */
export interface TradeInput {
  readonly id: string;
  readonly lotId: string;
  readonly on: CalendarDate;
  readonly kind: TradeKind;
  readonly quantity: number;
  readonly price?: number | undefined;
  readonly cost?: number | undefined;
  /** 金の 1 本の重さ (g)。省いたら、持ち分と同じ。違えば断る */
  readonly weight?: number | undefined;
  /** `plan` (積立) か `reinvest` (再投資) */
  readonly from?: string | undefined;
}

/** 売買があるために、できないこと */
export type TradeLimit =
  /** 持っている数より多く売ることになる */
  | 'not-enough'
  /** 持ち分の始まりか、精錬分割した日より前 */
  | 'before-start'
  /** まとめた古い売買の途中に入る日で、順番が決まらない */
  | 'in-folded'
  /** 後で精錬分割に出した分の、買った額が変わる */
  | 'split-later';

export type TradeProblem =
  | TradeLimit
  /** 種類か、値の決まりに合わない */
  | 'invalid'
  /** 足す ID がもうあるか、持ち分か直すものがない */
  | 'changed'
  /** 精錬分割した持ち分には、買い足せない */
  | 'split-lot'
  /** 重さの違うバー */
  | 'other-weight'
  /** 記録の大きさの上限を超える */
  | 'too-large';

/** 一部を精錬分割に出した分の、売買の ID。分割してできた持ち分から決まる */
export const splitTradeId = (receivedId: string): string => shortHash(`split ${receivedId}`);
/** 売買のある持ち分から、精錬分割でできた持ち分か。元の持ち分に出した分が残っていれば返す */
export const splitSourceOf = (
  { trades = [] }: Pick<Product, 'trades'>,
  lotId: string,
): Trade | undefined => trades.find(({ id }) => id === splitTradeId(lotId));

export const isTraded = (
  { trades = [], tradeSums = [] }: Pick<Product, 'trades' | 'tradeSums'>,
  lotId: string,
): boolean => [...trades, ...tradeSums].some((each) => each.lotId === lotId);

/** いつからの売買を入れられるか。始まりの日が分からなければ undefined で、いつでもよい */
export const tradableFrom = ({ boughtOn, split }: Lot): CalendarDate | undefined =>
  split?.on ?? boughtOn;

/**
 * 変えた後の売買が、合っているか。前から合っていなければ、直している途中なので断らない
 * @returns 断る理由。なければ undefined
 */
export function tradeLimitOf(
  before: Product,
  after: Product,
  lotId: string,
): 'not-enough' | 'split-later' | 'invalid' | undefined {
  const [from, to] = [before, after].map((product) => {
    const lot = product.lots?.find(({ id }) => id === lotId);
    return lot && { lot: heldLot(product, lot), split: splitCosts(product, lot) };
  });
  if (!to) return undefined;
  if (to.lot.quantity === undefined) {
    return from && from.lot.quantity === undefined ? undefined : 'not-enough';
  }
  if (to.lot.quantity > Math.max(MAX_HOLDING, from?.lot.quantity ?? 0)) return 'invalid';
  const isChanged = from?.split.some(({ id, cost }) => {
    const same = to.split.find((each) => each.id === id);
    return same && same.cost !== cost;
  });
  return isChanged ? 'split-later' : undefined;
}

/** 精錬分割に出した分の、買った額 */
const splitCosts = (product: Product, lot: Lot) =>
  tradeRows(product, lot).flatMap(({ item, cost }) =>
    'trade' in item && item.trade.from === SPLIT_ORIGIN ? [{ id: item.trade.id, cost }] : [],
  );

/** 買い増した、一部を売った、実際の数に合わせた。上限を超えたら、古いものを合計にまとめる */
export function addTrade(product: Product, input: TradeInput, now: number): Product | TradeProblem {
  const { trades = [], tradeSums = [] } = product;
  const lot = product.lots?.find(({ id }) => id === input.lotId);
  if (!accepts(kindOf(product), 'asset')) return 'invalid';
  if (!lot || trades.some(({ id }) => id === input.id)) return 'changed';
  if (foldedTradeIds(product).has(input.id) || tradeSums.some(({ id }) => id === input.id)) {
    return 'changed';
  }
  if (isGold(product.asset) && input.weight !== undefined && input.weight !== lot.weight) {
    return 'other-weight';
  }
  const trade = toTrade(product, lot, input, undefined);
  if (typeof trade === 'string') return trade;
  return changed(product, [...trades, trade], lot.id, now);
}

/** 持ち分と、したことは替えられない。替えるなら、消して足す */
export function replaceTrade(
  product: Product,
  input: TradeInput,
  now: number,
): Product | TradeProblem {
  const { trades = [], lots = [] } = product;
  const found = trades.find(({ id }) => id === input.id);
  const lot = lots.find(({ id }) => id === found?.lotId);
  if (!found || !lot || found.from === SPLIT_ORIGIN) return 'changed';
  if (input.lotId !== found.lotId || input.kind !== found.kind) return 'invalid';
  const trade = toTrade(product, lot, input, found);
  if (typeof trade === 'string') return trade;
  const replaced = { ...without(found, ['price', 'cost']), ...trade };
  return changed(
    markItemChecked(product, itemKey('trade', found.id)),
    trades.map((each) => (each === found ? replaced : each)),
    lot.id,
    now,
  );
}

/** 精錬分割に出した分は、分割を取り消して戻す */
export function removeTrade(product: Product, id: string, now: number): Product | TradeProblem {
  const { trades = [] } = product;
  const found = trades.find((trade) => trade.id === id);
  if (!found || found.from === SPLIT_ORIGIN) return 'changed';
  return changed(
    markItemChecked(product, itemKey('trade', id)),
    trades.filter((trade) => trade !== found),
    found.lotId,
    now,
  );
}

function changed(
  product: Product,
  trades: readonly Trade[],
  lotId: string,
  now: number,
): Product | TradeProblem {
  const after = withTrades(product, trades, now);
  return tradeLimitOf(product, after, lotId) ?? sized(product, withinTrades(after, product));
}

/** @returns 決まりに合わなければ、断る理由 */
function toTrade(
  product: Product,
  lot: Lot,
  { id, on, kind, quantity, price, cost, from }: TradeInput,
  found: Trade | undefined,
): Trade | TradeProblem {
  const hasBars = isGold(product.asset);
  const isAdjust = kind === 'adjust';
  if (!isTradeKind(kind)) return 'invalid';
  if (kind === 'buy' && lot.split) return 'split-lot';
  const isPrice = (value: number | undefined, before: number | undefined) =>
    value === undefined || isUnitPrice(value) || value === before;
  if (
    !((hasBars ? isBarCount(quantity) : isHolding(quantity)) || quantity === found?.quantity) ||
    !(isAdjust ? price === undefined : isPrice(price, found?.price)) ||
    !(isAdjust && !lot.split ? isPrice(cost, found?.cost) : cost === undefined) ||
    // 分割で受け取った本数より多くは、持てない
    (isAdjust && lot.split && quantity > (lot.split.into ?? lot.quantity))
  ) {
    return 'invalid';
  }
  const start = tradableFrom(lot);
  if (on !== found?.on) {
    if (start !== undefined && on < start) return 'before-start';
    const sums = (product.tradeSums ?? []).filter(({ lotId }) => lotId === lot.id);
    if (sums.some((sum) => isInside(sum, on, kind))) return 'in-folded';
  }
  return {
    ...{ id, lotId: lot.id, on, kind, quantity },
    ...(price !== undefined && { price }),
    ...(cost !== undefined && { cost }),
    ...(hasBars && lot.weight !== undefined && { weight: lot.weight }),
    ...(from !== undefined && { from }),
  };
}

/** 1 つもなくなったら、項目ごと外す */
export const withTrades = (
  product: Product,
  trades: readonly Trade[],
  editedAt: number,
): Product => ({
  ...without(product, ['trades']),
  ...(trades.length > 0 && { trades }),
  editedAt,
});

/** 持ち分と一緒に、その売買と、まとめた合計も消す */
export function withoutTradesOf(product: Product, lotId: string): Product {
  const { trades = [], tradeSums = [], tradeFolded = [] } = product;
  const gone = trades.filter((trade) => trade.lotId === lotId);
  const sums = tradeSums.filter((sum) => sum.lotId !== lotId);
  if (gone.length === 0 && sums.length === tradeSums.length) return product;
  const kept = trades.filter((trade) => trade.lotId !== lotId);
  const marked = gone.reduce(
    (each, { id }) => markItemChecked(each, itemKey('trade', id)),
    product,
  );
  const folded = tradeFolded.filter(({ sum }) => sums.some(({ id }) => id === sum));
  return {
    ...without(marked, ['trades', 'tradeSums', 'tradeFolded']),
    ...(kept.length > 0 && { trades: kept }),
    ...(sums.length > 0 && { tradeSums: sums }),
    ...(folded.length > 0 && { tradeFolded: folded }),
  };
}
