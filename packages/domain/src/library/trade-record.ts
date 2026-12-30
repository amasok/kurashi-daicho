import { markItemChecked } from './agent-mark.ts';
import { isBarCount, isGold, isHolding, isUnitPrice } from './asset.ts';
import type { CalendarDate } from './calendar-date.ts';
import { without } from './entries.ts';
import { heldLot, isInside, isTradeKind, type TradeKind, tradeRows } from './holding.ts';
import { itemKey } from './items.ts';
import { accepts, kindOf } from './kinds.ts';
import { type Lot, MAX_HOLDING, type Product, type Trade } from './product.ts';
import { isRateInput, sized } from './record-input.ts';
import { isSplitTaken, SPLIT_ORIGIN } from './split-source.ts';
import { isSplitCopy } from './stock-split.ts';
import { foldedTradeIds, withinTrades } from './trade-fold.ts';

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
  /** ドル建てだけ。`price` か `cost` と組の、その日の 1 ドルの銭。省いたら、分からないものとする */
  readonly usdSen?: number | undefined;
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
  | 'split-later'
  /** 精錬分割か取り消しの日より後に、実際の数に合わせてある。本数の増減が、いまの数に出ない */
  | 'adjusted-later';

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

export const isTraded = (
  {
    trades = [],
    tradeSums = [],
    stockSplits = [],
  }: Pick<Product, 'trades' | 'tradeSums' | 'stockSplits'>,
  lotId: string,
): boolean =>
  trades.some((trade) => trade.lotId === lotId && !isSplitCopy(trade)) ||
  tradeSums.some((sum) => sum.lotId === lotId) ||
  // 株式分割を当てた持ち分も、始まりの数と、いまの数が違う
  stockSplits.some(({ done, lots = [] }) => done && lots.some(({ id }) => id === lotId));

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

/** その ID の売買が、もうあるか、まとめたばかりか */
export const isTradeTaken = (product: Product, id: string): boolean =>
  (product.trades ?? []).some((trade) => trade.id === id) ||
  foldedTradeIds(product).has(id) ||
  (product.tradeSums ?? []).some((sum) => sum.id === id);

/** 買い増した、一部を売った、実際の数に合わせた。上限を超えたら、古いものを合計にまとめる */
export function addTrade(product: Product, input: TradeInput, now: number): Product | TradeProblem {
  const added = withAdded(product, [input], now);
  return typeof added === 'string' ? added : withinLimits(product, added, [input.lotId]);
}

/** いくつかを、並べて足す。大きさと、持っている数は、足し終えてから `withinLimits` で 1 度だけ確かめる */
export function withAdded(
  product: Product,
  inputs: readonly TradeInput[],
  now: number,
): Product | TradeProblem {
  const added: Trade[] = [];
  for (const input of inputs) {
    const lot = product.lots?.find(({ id }) => id === input.lotId);
    if (!accepts(kindOf(product), 'asset')) return 'invalid';
    if (!lot || isTradeTaken(product, input.id)) return 'changed';
    if (isGold(product.asset) && input.weight !== undefined && input.weight !== lot.weight) {
      return 'other-weight';
    }
    const trade = toTrade(product, lot, input, undefined);
    if (typeof trade === 'string') return trade;
    added.push(trade);
  }
  return added.length > 0
    ? withTrades(product, [...(product.trades ?? []), ...added], now)
    : product;
}

/** @param lotIds 売買を足した持ち分 */
export function withinLimits(
  before: Product,
  after: Product,
  lotIds: readonly string[],
): Product | TradeProblem {
  for (const lotId of lotIds) {
    const limit = tradeLimitOf(before, after, lotId);
    if (limit) return limit;
  }
  return sized(before, withinTrades(after, before));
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
  if (!found || !lot || isSplitTaken(product, found) || isSplitCopy(found)) return 'changed';
  if (input.lotId !== found.lotId || input.kind !== found.kind) return 'invalid';
  const trade = toTrade(product, lot, input, found);
  if (typeof trade === 'string') return trade;
  const replaced = { ...without(found, ['price', 'cost', 'usdSen']), ...trade };
  return changed(
    markItemChecked(product, itemKey('trade', found.id)),
    trades.map((each) => (each === found ? replaced : each)),
    lot.id,
    now,
  );
}

/** 精錬分割に出した分は、受け取った持ち分があるうちは、分割を取り消して戻す */
export function removeTrade(product: Product, id: string, now: number): Product | TradeProblem {
  const { trades = [] } = product;
  const found = trades.find((trade) => trade.id === id);
  if (!found || isSplitTaken(product, found) || isSplitCopy(found)) return 'changed';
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
  return withinLimits(product, withTrades(product, trades, now), [lotId]);
}

/** @returns 決まりに合わなければ、断る理由 */
function toTrade(
  product: Product,
  lot: Lot,
  { id, on, kind, quantity, price, cost, usdSen, from }: TradeInput,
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
    !isRateInput(product, usdSen, found?.usdSen) ||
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
    // 値段が分からなければ、レートだけを残さない
    ...(usdSen !== undefined && (price ?? cost) !== undefined && { usdSen }),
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
    ...without(marked, [
      'trades',
      'tradeSums',
      'tradeFolded',
      ...(sums.length > 0 ? [] : ['tradeFoldedIds' as const]),
    ]),
    ...(kept.length > 0 && { trades: kept }),
    ...(sums.length > 0 && { tradeSums: sums }),
    ...(folded.length > 0 && { tradeFolded: folded }),
  };
}
