import { isUsdSen } from '../currency/index.ts';
import { isDollar } from './currency.ts';
import { oneLine } from './links.ts';
import { withLessBefore } from './agent-before.ts';
import { foldFills } from './fuel-fold.ts';
import { jsonBytes } from './json-bytes.ts';
import { MAX_LIVE_RECORD_BYTES, MIN_FILLS, MIN_TRADES, type Product } from './product.ts';
import { settleSplits } from './stock-split-copy.ts';
import { foldTrades } from './trade-fold.ts';

// 記録に 1 つずつ足すものの、入れる前の確かめ

/** 暗号にすると増えるバイト数 (形の版 1、IV 12、確かめる値 16) */
const SEALED_OVERHEAD = 29;

/** 長さに収まるか。前から入っている文は、長くても断らない */
export const fits = (text: string, length: number, before: string | undefined): boolean =>
  text.isWellFormed() &&
  (text.length <= length || text === before?.trim() || text === oneLine(before ?? '').trim());

/** 買った日のレートとして入れてよいか。ドル建てだけ。前から入っている値は、範囲の外でも断らない */
export const isRateInput = (
  { asset }: Pick<Product, 'asset'>,
  usdSen: number | undefined,
  before: number | undefined,
): boolean => usdSen === undefined || (isDollar(asset) && (isUsdSen(usdSen) || usdSen === before));

/**
 * 端末に置く前に断る。断る前に、古い給油と売買をまとめる。前より小さくなるなら、超えていても断らない。
 * 減らせなくなるため
 */
export function sized(before: Product, after: Product): Product | 'too-large' {
  const fitted = fittedRecord(after);
  const bytes = sealedBytes(fitted);
  return bytes > MAX_LIVE_RECORD_BYTES && bytes > sealedBytes(before) ? 'too-large' : fitted;
}

/**
 * 大きさの上限を超えていれば、収まるまで、古い給油を年ごとの合計に、古い売買を持ち分ごとの合計にまとめる。
 * 直近の給油 10 回と、売買 12 個は残す。それでも収まらなければ、まとめても足しにならないので、そのまま返す。
 * その前に、前の版のための、株式分割の写しを作り直し、エージェントが書き換える前の内容を、大きいものから捨てる
 * @param reserved 空けておく大きさ (バイト)
 */
export function fittedRecord(product: Product, reserved = 0): Product {
  const settled = settleSplits(product);
  // 消した記録でも捨てる。重なりをまとめた後に、前の内容のせいで送れなくしないため
  const hasBefore = settled.agent?.before !== undefined;
  const excess = hasBefore ? sealedBytes(settled) + reserved - MAX_LIVE_RECORD_BYTES : 0;
  return fitted(
    fitted(withLessBefore(settled, excess), reserved, 'fuel', MIN_FILLS, foldFills),
    reserved,
    'trades',
    MIN_TRADES,
    foldTrades,
  );
}

function fitted(
  product: Product,
  reserved: number,
  list: 'fuel' | 'trades',
  least: number,
  fold: (product: Product, keep: number) => Product,
): Product {
  const isWithin = (each: Product) => sealedBytes(each) + reserved <= MAX_LIVE_RECORD_BYTES;
  const count = product[list]?.length ?? 0;
  if (count <= least || product.deletedAt !== undefined || isWithin(product)) return product;
  // 大きさを測るのは重い。たいていは 1 つか 2 つで足りるので、減らす数を倍にしながら、収まる所を探す
  let [kept, over] = [count - 1, count];
  let found = fold(product, kept);
  while (!isWithin(found)) {
    if (kept === least) return product;
    over = kept;
    kept = Math.max(least, 2 * kept - count);
    found = fold(product, kept);
  }
  // 通り過ぎた分を、半分ずつにして戻す
  while (over - kept > 1) {
    const middle = Math.floor((kept + over) / 2);
    const folded = fold(product, middle);
    if (isWithin(folded)) [kept, found] = [middle, folded];
    else over = middle;
  }
  return found;
}

/** 暗号にした後の大きさ (バイト) */
export const sealedBytes = (record: object): number => SEALED_OVERHEAD + jsonBytes(record);
