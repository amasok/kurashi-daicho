import {
  isPriceSheet,
  type CalendarDate,
  type NewerProduct,
  type PriceSheet,
  type Product,
  readPriceSheet,
  withDueSplits,
  withSheets,
} from '@torisetsu/domain/library';
import type { Shelf, Shown } from './shelf.ts';

// エージェントがまとめて入れた値段を、見せるときだけ合わせる (docs/assets.md の「値段の記録」)

/** 製品としては見せないもの */
export const isHiddenRecord = ({ contents }: Shown): boolean =>
  isPriceSheet(contents.copy?.product);

/** その保管庫での、記録の ID */
export interface Origin {
  readonly shelf: Shelf;
  readonly id: string;
}

/** 共有の相手が書いた記録 1 つで、ほかの記録まで見えなくしない。計算できなければ、記録のまま見せる */
function withShown<T extends Product | NewerProduct>(
  product: T,
  from: readonly { readonly id: string; readonly sheets: readonly PriceSheet[] }[],
  today: CalendarDate,
): T {
  try {
    const priced = from.reduce((each, { id, sheets }) => withSheets(each, [id], sheets), product);
    return withDueSplits(priced, today);
  } catch {
    return product;
  }
}

export type ShownPrices = ReturnType<typeof createShownPrices>;

export function createShownPrices() {
  /** 開いた記録は変わらないので、確かめた結果と、合わせた結果を覚えておく */
  const read = new WeakMap<object, PriceSheet | null>();
  const made = new WeakMap<
    object,
    { readonly key: readonly unknown[]; readonly shown: Product | NewerProduct }
  >();

  /** 棚の中身は、変わるたびに新しい Map になる */
  const found = new WeakMap<object, readonly PriceSheet[]>();

  function sheetsIn(shelf: Shelf): readonly PriceSheet[] {
    const products = shelf.products();
    const sheets = found.get(products) ?? collect(products);
    found.set(products, sheets);
    return sheets;
  }

  const collect = (products: ReturnType<Shelf['products']>): readonly PriceSheet[] =>
    [...products.values()].flatMap((shown) => {
      const product = shown.contents.copy?.product;
      if (!product || !isHiddenRecord(shown)) return [];
      const known = read.get(product);
      const sheet = known === undefined ? (readPriceSheet(product) ?? null) : known;
      read.set(product, sheet);
      return sheet ?? [];
    });

  /**
   * 値段の記録を合わせて、見せる形にする。どの ID も、その記録のあった保管庫のものとだけ合わせる。
   * ほかの保管庫の人が、自分の保管庫にない銘柄の値段を変えられないようにするため
   * @param origins いまの記録と、移す前の記録
   * @param today 効力が出る日が来た株式分割も、当てて見せる
   * @returns 合わせるものがなければ、渡された記録をそのまま返す
   */
  return function show<T extends Product | NewerProduct>(
    product: T,
    origins: readonly Origin[],
    today: CalendarDate,
  ): T {
    if (!product.asset) return product;
    const from = origins.map(({ shelf, id }) => ({ id, sheets: sheetsIn(shelf) }));
    const key = [today, ...from.flatMap(({ id, sheets }) => [id, ...sheets])];
    const known = made.get(product);
    if (known?.key.length === key.length && known.key.every((each, index) => each === key[index])) {
      return known.shown as T;
    }
    const shown = withShown(product, from, today);
    made.set(product, { key, shown });
    return shown;
  };
}
