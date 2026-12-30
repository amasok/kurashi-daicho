import type { Currency } from '../currency/index.ts';
import type { AssetType } from './asset.ts';
import type { Asset, NewerProduct, Product } from './product.ts';

// 資産の額の通貨と、記録の `format` (docs/assets.md の「ドル建ての記録」)。通貨は銘柄に 1 つで、値段・買値・売買・
// 配当は、どれもその通貨で読む

/** 1 つだった「海外株・ETF」を分けた、2 つの種類。ドル建てにできるのも、この 2 つだけ */
export const FOREIGN_TYPES = ['stock-foreign', 'etf'] as const satisfies readonly AssetType[];
export type ForeignType = (typeof FOREIGN_TYPES)[number];

/** 通貨を選べる種類か */
export const takesCurrency = ({ type }: Pick<Asset, 'type'>): boolean =>
  FOREIGN_TYPES.some((each) => each === type);

/** 額を読む通貨。知らない通貨か、選べない種類に入っていれば undefined で、円とみなさない */
export const currencyOf = (
  asset: Pick<Asset, 'type' | 'currency'> | undefined,
): Currency | undefined =>
  asset?.currency === undefined
    ? 'jpy'
    : asset.currency === 'usd' && takesCurrency(asset)
      ? 'usd'
      : undefined;
export const isDollar = (asset: Pick<Asset, 'type' | 'currency'> | undefined): boolean =>
  currencyOf(asset) === 'usd';

/** ドル建てを知らない画面に、ドルの数を円と読ませて直させないため、ドル建ては 2 にする */
export const formatOf = ({ asset }: Pick<Product, 'asset'>): Product['format'] =>
  asset?.currency === undefined ? 1 : 2;

/**
 * この版で直せる記録か。`format` が 2 でも、ドル建ての資産でなければ、この版の知らない使い方なので、直さない
 */
export const isKnownFormat = (product: Product | NewerProduct): product is Product =>
  product.format === (isDollar(product.asset) ? 2 : 1) && currencyOf(product.asset) !== undefined;
