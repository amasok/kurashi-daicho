import { assetTypeName, isAtPar, isKnownAssetType } from './asset.ts';
import { disposalOf } from './disposal.ts';
import { KINDS, kindOf } from './kinds.ts';
import { documentsInUse } from './picture.ts';
import type { NewerProduct, Product } from './product.ts';

/** ひらがなと、同じ並びのカタカナとの差 */
const TO_KATAKANA = 0x60;

/** 探すときに比べる形にする。製品 1 つにつき 1 度だけ作り、メモリだけに置く */
export function searchKeys(product: Product | NewerProduct): string[] {
  const {
    warranties,
    name,
    nickname,
    maker,
    model,
    place,
    shop: boughtAt,
    orderNumber,
    note,
    siteUrl,
    deadlines = [],
    payments = [],
    care = [],
  } = product;
  // 同じ店で何度も買うので、重なりを除く
  const bought = new Set((product.purchases ?? []).flatMap(({ shop, note: memo }) => [shop, memo]));
  // ナンバーと車台番号は入れない。エージェントの検索も、この関数を使う
  const cared = new Set((product.careLog ?? []).flatMap(({ shop, note: memo }) => [shop, memo]));
  const filled = new Set((product.fuel ?? []).flatMap(({ shop, note: memo }) => [shop, memo]));
  const given = (product.benefits ?? []).flatMap(({ name: label, note: memo }) => [label, memo]);
  const { type = '', code, sector, region, purity, profile, holder } = product.asset ?? {};
  const held = new Set(
    (product.lots ?? []).flatMap((lot) => [lot.holder, lot.account, lot.shop, lot.split?.shop]),
  );
  return [
    ...[name, nickname, maker, model, place, boughtAt, orderNumber, note],
    siteUrl?.slice('https://'.length),
    KINDS[kindOf(product)].name,
    ...[...deadlines, ...payments, ...care, ...documentsInUse(product)].map((item) => item.name),
    ...warranties.flatMap((each) => [each.name, each.maker, each.model, each.covers, each.contact]),
    disposalOf(product)?.to,
    disposalOf(product)?.note,
    ...bought,
    ...cared,
    ...filled,
    product.asset && isKnownAssetType(type) ? assetTypeName(product.asset) : undefined,
    isAtPar(product.asset) ? '個人向け国債' : undefined,
    ...[code, sector, region, purity, profile?.text, holder],
    ...held,
    ...given,
  ].flatMap((text) => (text === undefined ? [] : [fold(text)]));
}

/** 空白で区切った言葉が、すべて `searchKeys` のどれかに入っているか */
export function matchesSearch(keys: readonly string[], query: string): boolean {
  return query
    .split(/\s+/u)
    .map(fold)
    .every((word) => keys.some((key) => key.includes(word)));
}

/**
 * 全角と半角、大文字と小文字、ひらがなとカタカナをそろえ、ハイフンと空白と見えない文字を除く。2 度通しても同じ。
 * 間の文字を除くと、離れていたサロゲートや濁点がつながるので、前と後でそろえる
 */
export function fold(text: string): string {
  return text
    .toWellFormed()
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{Dash_Punctuation}\p{Default_Ignorable_Code_Point}\u2212\s]/gu, '')
    .replace(/[\u3041-\u3096\u309d\u309e]/g, (letter) =>
      String.fromCharCode(letter.charCodeAt(0) + TO_KATAKANA),
    )
    .normalize('NFKC');
}
