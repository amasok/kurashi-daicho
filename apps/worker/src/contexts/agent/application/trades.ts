import {
  heldLot,
  isDollar,
  isTradeKind,
  shownQuantity,
  type Lot,
  type TradeRow,
  tradeRows,
  type TradeSum,
} from '@torisetsu/domain/library';
import { priceShown } from './assets.ts';
import { shownRate } from './rates.ts';
import type { AnyProduct } from './records.ts';

const TRADE_ORIGINS = ['plan', 'reinvest', 'split'];

// エージェントに見せる、売買の記録 (docs/assets.md の「売買の記録」)。返す項目は 1 つずつ選ぶ

/** 1 度に返す数。銘柄の全部の持ち分を合わせて数える */
const SHOWN_TRADES = 20;

/** 新しい順。古いものをまとめた合計は、いつからいつまでの何回分かだけを返す */
export function tradesOf(product: AnyProduct, lots: readonly Lot[]) {
  const { trades = [], tradeSums = [] } = product;
  if (trades.length + tradeSums.length === 0) return {};
  const rows = lots.flatMap((lot) => tradeRows(product, lot)).flatMap(rowOf(product));
  // 日が同じものは、持ち分ごとの順のままにする
  const sorted = rows.sort((a, b) => (a.on === b.on ? 0 : a.on < b.on ? 1 : -1));
  return {
    trades: sorted.slice(0, SHOWN_TRADES),
    ...(tradeSums.length > 0 && { foldedTrades: tradeSums.slice(0, SHOWN_TRADES).map(shownSum) }),
  };
}

const rowOf =
  ({ asset }: Pick<AnyProduct, 'asset'>) =>
  ({ item, gain, dollarGain }: TradeRow) => {
    if (!('trade' in item) || !isTradeKind(item.trade.kind)) return [];
    const { id, lotId, on, kind, quantity, price, cost, weight, from } = item.trade;
    // 記録の文字は、決まったもののほかは渡さない
    const origin = TRADE_ORIGINS.find((each) => each === from);
    const shown = {
      ...{ id, lotId, on, kind, quantity: shownQuantity(asset, quantity) },
      ...{ price: priceShown(asset, price), cost: priceShown(asset, cost) },
      ...{ weight, from: origin },
    };
    if (!isDollar(asset)) return [{ ...shown, gain }];
    return [
      {
        ...{ ...shown, ...shownRate(asset, item.trade) },
        ...{ gain: dollarGain === undefined ? undefined : dollarGain / 100, gainInYen: gain },
      },
    ];
  };

const shownSum = ({ lotId, kind, from, to, count }: TradeSum) => ({ lotId, kind, from, to, count });

/** 足した 1 つと、その後の持ち分 */
export function tradeOf(product: AnyProduct, lotId: string, tradeId: string) {
  const lot = product.lots?.find(({ id }) => id === lotId);
  if (!lot) return {};
  const trade = tradeRows(product, lot)
    .flatMap(rowOf(product))
    .find(({ id }) => id === tradeId);
  return { trade, lot: heldLot(product, lot) };
}
