import { isEqual } from './equal.ts';
import type { Product, ProductLink, Warranty } from './product.ts';

/** 値が 1 つだけの項目。重なったときに、選んでもらう順に並べる */
export const SINGLE_FIELDS = [
  'name',
  'nickname',
  'maker',
  'model',
  'purchasedOn',
  'price',
  'note',
  'siteUrl',
  'disposedOn',
  'picture',
] as const;
export type SingleField = (typeof SINGLE_FIELDS)[number];

type Items = Pick<Product, SingleField | 'warranties' | 'links' | 'documents' | 'manual'>;

/** エージェントが渡した、説明書の URL の項目の名前 */
export const MANUAL_ITEM = 'manual';

/** 説明書の取得元。取ってくる前も後も、同じ URL を返す */
export const manualSource = ({
  documents,
  manual,
}: Pick<Items, 'documents' | 'manual'>): string | undefined =>
  manual?.url ??
  documents.find(
    ({ type, deletedAt, sourceUrl }) =>
      type === 'manual' && deletedAt === undefined && sourceUrl !== undefined,
  )?.sourceUrl;

/** 保証とリンクは、ID ごとに 1 つの項目とみなす */
export const itemKey = (item: 'warranty' | 'link', id: string): string => `${item}:${id}`;

/** 入っている項目の名前。書類は、エージェントが渡した説明書だけを入れる */
export const enteredItems = (product: Items): string[] => [
  ...SINGLE_FIELDS.filter((name) => product[name] !== undefined),
  ...product.warranties.map(({ id }) => itemKey('warranty', id)),
  ...(product.links ?? []).map(({ id }) => itemKey('link', id)),
  ...(manualSource(product) === undefined ? [] : [MANUAL_ITEM]),
];

/** 名前の指す項目の値。`known` は、この版が知っている名前か */
export function itemValue(
  product: Items,
  key: string,
): { readonly known: boolean; readonly value?: unknown } {
  const field = SINGLE_FIELDS.find((name) => name === key);
  if (field) return { known: true, value: product[field] };
  if (key === MANUAL_ITEM) return { known: true, value: manualSource(product) };
  const [, item, id] = /^(warranty|link):(.+)$/.exec(key) ?? [];
  if (item === undefined) return { known: false };
  const list: readonly (Warranty | ProductLink)[] =
    item === 'warranty' ? product.warranties : (product.links ?? []);
  return { known: true, value: list.find((found) => found.id === id) };
}

/** 値が違う項目の名前。足したものも、空にしたか消したものも入る */
export const changedItems = (before: Items, after: Items): string[] =>
  [...new Set([...enteredItems(before), ...enteredItems(after)])].filter(
    (key) => !isEqual(itemValue(before, key).value, itemValue(after, key).value),
  );
