import { isCrypto, isHolding, isUnitPrice, perOf } from './asset.ts';
import type { Asset, Product, Trade, TradeSum } from './product.ts';

// 暗号資産の数と値段の単位 (docs/assets.md の「暗号資産」)。記録の数と値段は、ほかの資産と同じ小数 4 桁までで、
// 額は「数 × 値段 ÷ `per`」。`per` を大きくして、数か値段を大きい数で持ち、1 枚を単位にしたときの桁を増やす。
// 前の版で読んでも、額は同じになる。画面とエージェントには、ここを通して、1 枚を単位にして見せる

/** 1 枚の値段が高いもの。記録の数は 0.0001 枚を 1 とし、値段は 1 枚あたり */
export const FINE_COIN_PER = 10_000;
/** 1 枚の値段が安いもの。記録の数は 1 枚を 1 とし、値段は 100 万枚あたり */
export const CHEAP_COIN_PER = 1_000_000;

type CoinLike = Pick<Asset, 'type' | 'per'> | undefined;

/** 1 枚を単位にした数か値段を、記録の値にするときに、ずらす桁 */
interface Digits {
  readonly quantity: number;
  readonly price: number;
}
const PLAIN: Digits = { quantity: 0, price: 0 };
const DIGITS: Partial<Record<number, Digits>> = {
  [FINE_COIN_PER]: { quantity: 4, price: 0 },
  [CHEAP_COIN_PER]: { quantity: 0, price: 6 },
};
const digitsOf = (asset: CoinLike): Digits => (isCrypto(asset) && DIGITS[perOf(asset)]) || PLAIN;

/** 1 枚の値段が安いか高いかで選ぶ、はじめの `per` */
export const coinPerOf = (isCheap: boolean): number => (isCheap ? CHEAP_COIN_PER : FINE_COIN_PER);
/** 1 枚の値段が安いコインの持ち方か */
export const isCheapCoin = (asset: CoinLike): boolean =>
  isCrypto(asset) && perOf(asset) === CHEAP_COIN_PER;

/** 記録に使える小数の桁 */
const DECIMALS = 4;
/** 入れられる小数の桁。どの種類でも使える */
export const quantityDecimals = (asset: CoinLike): number => DECIMALS + digitsOf(asset).quantity;
export const priceDecimals = (asset: CoinLike): number => DECIMALS + digitsOf(asset).price;

/** 小数点をずらす。10 の累乗を掛けると誤差が出るので、文字のまま行う */
function shifted(value: number, decimals: number, by: number): number {
  const moved = Number(`${value.toFixed(decimals)}e${String(by)}`);
  // 範囲を外れた、とても大きい数は、文字にすると指数が付いている
  return Number.isNaN(moved) ? value * 10 ** by : moved;
}

const shownIn = (value: number, digits: number): number =>
  digits === 0 ? value : shifted(value, DECIMALS, -digits);
/** 記録の数を、見せる数にする。暗号資産は枚数。ほかの種類では、そのまま */
export const shownQuantity = (asset: CoinLike, quantity: number): number =>
  shownIn(quantity, digitsOf(asset).quantity);
/** 記録の値段を、見せる値段にする。暗号資産は 1 枚あたり。ほかの種類では、そのまま */
export const shownPrice = (asset: CoinLike, price: number): number =>
  shownIn(price, digitsOf(asset).price);

const storedIn = (value: number, digits: number): number | undefined =>
  Number(value.toFixed(DECIMALS + digits)) === value
    ? shifted(value, DECIMALS + digits, digits)
    : undefined;
/** 入れた数を、記録の数にする。桁が細かすぎるか、範囲の外なら undefined で、丸めない */
export function storedQuantity(asset: CoinLike, quantity: number): number | undefined {
  const stored = storedIn(quantity, digitsOf(asset).quantity);
  return isHolding(stored) ? stored : undefined;
}
/** 入れた値段を、記録の値段にする。決まりは `storedQuantity` と同じ */
export function storedPrice(asset: CoinLike, price: number): number | undefined {
  const stored = storedIn(price, digitsOf(asset).price);
  return isUnitPrice(stored) ? stored : undefined;
}

type Amounts = Pick<Product, 'lots' | 'quotes' | 'trades' | 'tradeSums'>;
/** `per` で意味の変わる数が、1 つでも入っているか */
export const hasUnits = ({ lots = [], quotes = [], trades = [], tradeSums = [] }: Amounts) =>
  [lots, quotes, trades, tradeSums].some((list) => list.length > 0);

/** 10 の累乗を掛けるか割る。割り切れなければ undefined */
function scaledBy(value: string, digits: number): string | undefined {
  const power = 10n ** BigInt(Math.abs(digits));
  if (digits >= 0) return (BigInt(value) * power).toString();
  return BigInt(value) % power === 0n ? (BigInt(value) / power).toString() : undefined;
}

/** 正しく表せない数があった */
class Unfit extends Error {}

/**
 * 暗号資産の記録を、ほかの `per` の持ち方に直す。額は変わらない
 * @returns 桁が足りないか、範囲を外れる数があれば undefined
 */
export function withCoinPer(product: Product, per: number): Product | undefined {
  const { asset, lots, trades, tradeSums, tradeFolded, quotes } = product;
  if (!asset || perOf(asset) === per) return product;
  const to = { ...asset, per };
  if (!hasUnits(product)) return { ...product, asset: to };
  const fit = <T>(value: T | undefined): T => {
    if (value === undefined) throw new Unfit();
    return value;
  };
  const count = (value: number) => fit(storedQuantity(to, shownQuantity(asset, value)));
  const money = (value: number) => fit(storedPrice(to, shownPrice(asset, value)));
  const [before, after] = [digitsOf(asset), digitsOf(to)];
  const counted = after.quantity - before.quantity;
  const priced = after.price - before.price;
  const each = <T extends Partial<Pick<Trade, 'quantity' | 'price' | 'cost'>>>(item: T): T => ({
    ...item,
    ...(item.quantity !== undefined && { quantity: count(item.quantity) }),
    ...(item.price !== undefined && { price: money(item.price) }),
    ...(item.cost !== undefined && { cost: money(item.cost) }),
  });
  const summed = (sum: TradeSum): TradeSum => ({
    ...sum,
    quantity: fit(scaledBy(sum.quantity, counted)),
    amount: fit(scaledBy(sum.amount, counted + priced)),
  });
  try {
    return {
      ...product,
      asset: to,
      ...(lots && { lots: lots.map(each) }),
      ...(trades && { trades: trades.map(each) }),
      ...(tradeSums && { tradeSums: tradeSums.map(summed) }),
      ...(tradeFolded && { tradeFolded: tradeFolded.map(each) }),
      ...(quotes && { quotes: quotes.map(each) }),
    };
  } catch (error) {
    if (error instanceof Unfit) return undefined;
    throw error;
  }
}
