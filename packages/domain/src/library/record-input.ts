import { oneLine } from './links.ts';
import { MAX_LIVE_RECORD_BYTES, type Product } from './product.ts';

// 記録に 1 つずつ足すものの、入れる前の確かめ

/** 暗号にすると増えるバイト数 (形の版 1、IV 12、確かめる値 16) */
const SEALED_OVERHEAD = 29;

/** 長さに収まるか。前から入っている文は、長くても断らない */
export const fits = (text: string, length: number, before: string | undefined): boolean =>
  text.isWellFormed() &&
  (text.length <= length || text === before?.trim() || text === oneLine(before ?? '').trim());

/** 端末に置く前に断る。前より小さくなるなら、超えていても断らない。減らせなくなるため */
export function sized(before: Product, after: Product): Product | 'too-large' {
  const bytes = sealedBytes(after);
  return bytes > MAX_LIVE_RECORD_BYTES && bytes > sealedBytes(before) ? 'too-large' : after;
}

export const sealedBytes = (product: Product): number =>
  encodeURIComponent(JSON.stringify(product)).replace(/%[0-9A-F]{2}/g, '_').length +
  SEALED_OVERHEAD;
