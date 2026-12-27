import type { NewerProduct, Product } from './product.ts';

/** ひらがなと、同じ並びのカタカナとの差 */
const TO_KATAKANA = 0x60;

/** 探すときに比べる形にする。製品 1 つにつき 1 度だけ作り、メモリだけに置く */
export function searchKeys({
  name,
  nickname,
  maker,
  model,
  note,
  siteUrl,
}: Product | NewerProduct): string[] {
  return [name, nickname, maker, model, note, siteUrl?.slice('https://'.length)].flatMap((text) =>
    text === undefined ? [] : [fold(text)],
  );
}

/** 空白で区切った言葉が、すべて名前・呼び名・メーカー・型番・メモ・公式サイトのどこかに入っているか */
export function matchesSearch(keys: readonly string[], query: string): boolean {
  return query
    .split(/\s+/u)
    .map(fold)
    .every((word) => keys.some((key) => key.includes(word)));
}

/** 全角と半角、大文字と小文字、ひらがなとカタカナをそろえ、ハイフンと空白と見えない文字を除く */
export function fold(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{Dash_Punctuation}\p{Default_Ignorable_Code_Point}\u2212\s]/gu, '')
    .replace(/[\u3041-\u3096\u309d\u309e]/g, (letter) =>
      String.fromCharCode(letter.charCodeAt(0) + TO_KATAKANA),
    );
}
