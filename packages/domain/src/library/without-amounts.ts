import { without } from './entries.ts';
import type { Lot, Product, Trade } from './product.ts';

/**
 * 通貨の違う額を外し、数だけを残す。円の数をドルと、ドルの数を円と読まないために、まとめる前に使う
 * (docs/assets.md の「重なりと大きさ」)
 * @param base 使うほうの通貨の、元の記録。渡すと、元からある持ち分・売買・値段・残高・配当は、そのときのものに戻す
 */
export function withoutAmounts(product: Product, base?: Product): Product {
  const { lots = [], trades = [], tradeSums = [], tradeFolded = [] } = product;
  const before = new Map((base?.lots ?? []).map((lot) => [lot.id, lot]));
  const isLeft = ({ lotId }: { readonly lotId: string }) => lots.some(({ id }) => id === lotId);
  const isNew = ({ lotId }: { readonly lotId: string }) => !before.has(lotId);
  const old = (base?.trades ?? []).filter(isLeft);
  const oldSums = (base?.tradeSums ?? []).filter(isLeft);
  const newSums = tradeSums
    .filter(isNew)
    .map((sum) => ({ ...without(sum, ['yen', 'unrated']), amount: '0', unpriced: sum.count }));
  const isIn = (sums: readonly { readonly id: string }[], sum: string) =>
    sums.some(({ id }) => id === sum);
  const lists = {
    lots: lots.map((lot) => withCostOf(lot, before.get(lot.id))),
    trades: [
      ...old,
      ...trades
        .filter(({ id }) => !old.some((trade) => trade.id === id))
        .map((trade): Trade => without(trade, ['price', 'cost', 'usdSen'])),
    ],
    tradeSums: [...oldSums, ...newSums],
    tradeFolded: [
      ...(base?.tradeFolded ?? []).filter(({ sum }) => isIn(oldSums, sum)),
      ...tradeFolded
        .filter(({ sum }) => isIn(newSums, sum))
        .map((entry) => without(entry, ['price', 'usdSen'])),
    ],
    quotes: base?.quotes ?? [],
    balances: base?.balances ?? [],
    dividends: base?.dividends ?? [],
    dividendLog: base?.dividendLog ?? [],
    // 直した配当の予定は、額なので残さない
    stockSplits: (product.stockSplits ?? []).map((split) => without(split, ['dividends'])),
  };
  return {
    ...without(product, Object.keys(lists) as (keyof typeof lists)[]),
    ...Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length > 0)),
  };
}

const withCostOf = (lot: Lot, before: Lot | undefined): Lot => ({
  ...without(lot, ['cost', 'usdSen']),
  ...(before?.cost !== undefined && { cost: before.cost }),
  ...(before?.usdSen !== undefined && { usdSen: before.usdSen }),
});
