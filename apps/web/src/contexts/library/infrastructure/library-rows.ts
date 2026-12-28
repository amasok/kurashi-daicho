import type { HeldProduct } from '../application/ports.ts';

// 控えの DB の形のうち、画面 (library-store.ts) と、通知を受けた Service Worker (app/push/) の両方が使うもの。
// 書くものは、ここに置かない

/** 鍵の DB (`torisetsu`) とは分ける。片方が壊れても、もう片方を使えるようにする */
export const DATABASE = 'torisetsu-library';
export const PRODUCTS = 'products';
export const OUTBOX = 'outbox';
/** 端末に置く形の版。知らない版は、消さずに残す (docs/release.md) */
export const FORMAT = 1;

export type VaultKey = [accountId: string, vaultId: string];
export type ProductKey = [...VaultKey, productId: string];

export interface ProductRow {
  readonly format: typeof FORMAT;
  readonly product: Omit<HeldProduct, 'pending'>;
}
