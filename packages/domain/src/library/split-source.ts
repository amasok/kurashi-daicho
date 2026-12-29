import type { Product, Trade } from './product.ts';
import { shortHash } from './short-hash.ts';

/** 精錬分割に出した分の印 */
export const SPLIT_ORIGIN = 'split';

/** 一部を精錬分割に出した分の、売買の ID。分割してできた持ち分から決まる */
export const splitTradeId = (receivedId: string): string => shortHash(`split ${receivedId}`);

/** 売買のある持ち分から、精錬分割でできた持ち分か。元の持ち分に出した分が残っていれば返す */
export const splitSourceOf = (
  { trades = [] }: Pick<Product, 'trades'>,
  lotId: string,
): Trade | undefined => {
  if (trades.length === 0) return undefined;
  const id = splitTradeId(lotId);
  return trades.find((trade) => trade.id === id);
};

/** 精錬分割に出した分で、受け取った持ち分がまだあるか。その間は、分割を取り消して戻す */
export const isSplitTaken = (
  { lots = [] }: Pick<Product, 'lots'>,
  { id, from }: Pick<Trade, 'id' | 'from'>,
): boolean => from === SPLIT_ORIGIN && lots.some((lot) => splitTradeId(lot.id) === id);
