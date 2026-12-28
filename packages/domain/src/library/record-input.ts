import { oneLine } from './links.ts';
import { foldFills } from './fuel-fold.ts';
import { MAX_LIVE_RECORD_BYTES, MIN_FILLS, type Product } from './product.ts';

// 記録に 1 つずつ足すものの、入れる前の確かめ

/** 暗号にすると増えるバイト数 (形の版 1、IV 12、確かめる値 16) */
const SEALED_OVERHEAD = 29;

/** 長さに収まるか。前から入っている文は、長くても断らない */
export const fits = (text: string, length: number, before: string | undefined): boolean =>
  text.isWellFormed() &&
  (text.length <= length || text === before?.trim() || text === oneLine(before ?? '').trim());

/**
 * 端末に置く前に断る。断る前に、古い給油をまとめる。前より小さくなるなら、超えていても断らない。
 * 減らせなくなるため
 */
export function sized(before: Product, after: Product): Product | 'too-large' {
  const fitted = fittedFuel(after);
  const bytes = sealedBytes(fitted);
  return bytes > MAX_LIVE_RECORD_BYTES && bytes > sealedBytes(before) ? 'too-large' : fitted;
}

/**
 * 大きさの上限を超えていれば、収まるまで、古い給油を年ごとの合計にまとめる。直近の 10 回は残す。
 * 10 回にしても収まらなければ、まとめても足しにならないので、そのまま返す
 * @param reserved 空けておく大きさ (バイト)
 */
export function fittedFuel(product: Product, reserved = 0): Product {
  const isWithin = (each: Product) => sealedBytes(each) + reserved <= MAX_LIVE_RECORD_BYTES;
  const count = product.fuel?.length ?? 0;
  if (count <= MIN_FILLS || product.deletedAt !== undefined || isWithin(product)) return product;
  // 大きさを測るのは重い。たいていは 1 つか 2 つで足りるので、減らす数を倍にしながら、収まる所を探す
  let [kept, over] = [count - 1, count];
  let fitted = foldFills(product, kept);
  while (!isWithin(fitted)) {
    if (kept === MIN_FILLS) return product;
    over = kept;
    kept = Math.max(MIN_FILLS, 2 * kept - count);
    fitted = foldFills(product, kept);
  }
  // 通り過ぎた分を、半分ずつにして戻す
  while (over - kept > 1) {
    const middle = Math.floor((kept + over) / 2);
    const folded = foldFills(product, middle);
    if (isWithin(folded)) [kept, fitted] = [middle, folded];
    else over = middle;
  }
  return fitted;
}

/**
 * 暗号にした後の大きさ (バイト)。1 回の書き込みで何度も測るので、文字を 1 回なめるだけにする。
 * 対にならないサロゲートは、`JSON.stringify` が `\ud800` の形に直してある
 */
export function sealedBytes(product: Product): number {
  const json = JSON.stringify(product);
  let bytes = SEALED_OVERHEAD;
  for (let index = 0; index < json.length; index += 1) {
    const code = json.charCodeAt(index);
    const isSurrogate = code >= 0xd800 && code <= 0xdfff;
    bytes += code < 0x80 ? 1 : code < 0x800 || isSurrogate ? 2 : 3;
  }
  return bytes;
}
