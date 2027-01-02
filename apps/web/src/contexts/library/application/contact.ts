import { itemKey, type Product, readLinkUrl, uncheckedItems } from '@torisetsu/domain/library';

/** 国内の番号。国際電話になる 00 と 010 で始まるものは、電話番号とみなさない */
const PHONE = /^0(?!10)(?:[5-9]0\d{8}|[1-9]\d{8})$/;
const HYPHENS = /^\d{2,5}-\d{1,4}-\d{3,4}$/;

/**
 * 連絡先の行き先。全体が、国内の電話番号か https の URL のときだけ。開く先が、見えている文字と違わないように、
 * ブラウザがそろえると変わる URL (似た文字のドメインなど) も、文字のままにする
 * @returns `tel:` か `https:` で始まる。はっきり分からなければ undefined
 */
export function contactHref(contact: string): string | undefined {
  const text = contact.trim();
  const digits = HYPHENS.test(text) ? text.replaceAll('-', '') : text;
  if (PHONE.test(digits)) return `tel:${digits}`;
  const { url } = readLinkUrl(text);
  return url !== undefined && (url === text || url === `${text}/`) ? url : undefined;
}

/** エージェントが入れて、まだ人が確かめていない保証。連絡先を押せるようにしない */
export const isUncheckedWarranty = (product: Pick<Product, 'agent'>, id: string): boolean =>
  uncheckedItems(product).includes(itemKey('warranty', id));
