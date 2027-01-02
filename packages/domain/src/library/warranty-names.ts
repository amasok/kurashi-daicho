import { markItemChecked } from './agent-mark.ts';
import { hasTerms, without } from './entries.ts';
import { itemKey } from './items.ts';
import type { Product, ProductDocument, ProductLink, Warranty } from './product.ts';

export type WarrantyNames = Pick<Warranty, 'name' | 'maker' | 'model'>;
/** 項目ごと渡さなければ、変えない。undefined なら、なくす */
export type WarrantyTerms = { readonly [Name in 'covers' | 'contact']?: string | undefined };

/** 渡さなかった、対象になるものか連絡先がある。画面に出していないので、確かめたことにしない */
const hidesTerms = ({ covers, contact }: Warranty, given: WarrantyTerms): boolean =>
  hasTerms({
    ...(!('covers' in given) && covers !== undefined && { covers }),
    ...(!('contact' in given) && contact !== undefined && { contact }),
  });

/** 保証の名前・メーカー・型番と、対象になるもの・連絡先だけを変える。名前・メーカー・型番は、渡さなければなくす。期限と知らせる日は、そのまま残す */
export const nameWarranty = (
  product: Product,
  id: string,
  names: WarrantyNames & WarrantyTerms,
  now: number,
): Product => ({
  ...(product.warranties.some((warranty) => warranty.id === id && hidesTerms(warranty, names))
    ? product
    : markItemChecked(product, itemKey('warranty', id))),
  warranties: product.warranties.map((warranty) =>
    warranty.id === id
      ? (Object.fromEntries(
          Object.entries({ ...without(warranty, ['name', 'maker', 'model']), ...names }).filter(
            ([, value]) => value !== undefined,
          ),
        ) as unknown as Warranty)
      : warranty,
  ),
  editedAt: now,
});

/**
 * 書類とリンクを、保証に結び付けるか、外す
 * @param targets 変えるものだけの、書類かリンクの ID と、結び付ける保証の ID。外すなら undefined
 */
export function withWarrantyIds(
  product: Product,
  targets: ReadonlyMap<string, string | undefined>,
  now: number,
): Product {
  const change = <Item extends ProductDocument | ProductLink>(item: Item): Item => {
    if (!targets.has(item.id)) return item;
    const warrantyId = targets.get(item.id);
    return {
      ...without(item, ['warrantyId']),
      ...(warrantyId !== undefined && { warrantyId }),
    } as Item;
  };
  const changedLinks = (product.links ?? []).filter(({ id }) => targets.has(id));
  return {
    ...changedLinks.reduce(
      (marked, { id }) => markItemChecked(marked, itemKey('link', id)),
      product,
    ),
    documents: product.documents.map(change),
    ...(product.links && { links: product.links.map(change) }),
    editedAt: now,
  };
}
