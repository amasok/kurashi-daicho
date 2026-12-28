import { MAX_QUANTITY, MIN_QUANTITY } from './product.ts';
import { fold } from './search.ts';

// 消耗品の量と単位。買った記録・標準の量・家にある量で、同じに扱う (docs/supplies.md)

export const isQuantity = (quantity: number | undefined): quantity is number =>
  quantity !== undefined && quantity >= MIN_QUANTITY && quantity <= MAX_QUANTITY;

/** 単位の書き方の違い (全角、大文字) をそろえる。g と kg のような換算はしない */
export const unitKey = ({ unit = '' }: { readonly unit?: string | undefined }): string =>
  fold(unit);
