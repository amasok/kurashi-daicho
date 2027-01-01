import { isLinkUrl, readLinkUrl } from './link-url.ts';
import { markItemChecked, withoutGoneManual } from './agent-mark.ts';
import { itemKey } from './items.ts';
import type { Product, ProductLink } from './product.ts';
import { DOCUMENT_TYPES, MAX_TEXT_LENGTH } from './product.ts';

/** 画面で入れるもの。まだ確かめていない */
export type LinkInput = Omit<ProductLink, 'id'>;

/** 貼ってあるリンク。`https:` でないものは、どこから入っても出さない */
export const linksOf = ({ links = [] }: Pick<Product, 'links'>): ProductLink[] =>
  links.filter(({ url }) => isLinkUrl(url));

/** 名前を 1 行にする。改行や、文字の向きを変える文字で、行き先を偽れないように */
export const oneLine = (text: string): string =>
  text.replace(/[\s\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]+/gu, ' ');

/** 目に見える文字だけにする。絵文字をつなぐ文字も除くので、確かめるときだけに使い、画面には出さない */
export const visibleText = (text: string): string =>
  text.replace(/[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Co}\s\u2800\u{1D159}]/gu, '');

/** 目に見える文字があるか。見えない文字だけにすると、空にしたのと同じになる */
export const isVisible = (text: string): boolean => text.isWellFormed() && visibleText(text) !== '';

/** @returns 決まりに合わなければ undefined */
export function checkLink({ type, name, url }: LinkInput): LinkInput | undefined {
  const plain = name.trim();
  const { url: read } = readLinkUrl(url);
  const isNamed = plain !== '' && plain.length <= MAX_TEXT_LENGTH && plain.isWellFormed();
  return read !== undefined && isNamed && DOCUMENT_TYPES.includes(type)
    ? { type, name: plain, url: read }
    : undefined;
}

export const addLink = (product: Product, link: ProductLink, now: number): Product =>
  withLinks(product, [...(product.links ?? []), link], now);

/** 知らない項目は、そのまま残す。人が直したので、確かめたことにする */
export const replaceLink = (product: Product, link: ProductLink, now: number): Product =>
  withLinks(
    markItemChecked(product, itemKey('link', link.id)),
    (product.links ?? []).map((found) => (found.id === link.id ? { ...found, ...link } : found)),
    now,
  );

/** 元の書類は消えないので、「消したもの」には残さない */
export const removeLink = (product: Product, id: string, now: number): Product =>
  withLinks(
    markItemChecked(product, itemKey('link', id)),
    (product.links ?? []).filter((link) => link.id !== id),
    now,
  );

function withLinks(product: Product, links: readonly ProductLink[], editedAt: number): Product {
  const edited: { -readonly [Name in keyof Product]: Product[Name] } = {
    ...product,
    links,
    editedAt,
  };
  if (links.length === 0) delete edited.links;
  // 説明書が付いたので、「説明書がない」という状態は残さない
  if (linksOf(edited).some(({ type }) => type === 'manual')) delete edited.manual;
  return withoutGoneManual(edited);
}
