// 数の欄に出す文字。欄の中だけで 3 桁ごとのカンマを付け、画面の持つ値には入れない

/** ¥ や、後ろの「円」「km」が付いていてもよい。数字の間にほかの文字があれば、数として扱わない */
const NUMBER =
  /^([\s¥￥\\]*)(?=[,，]*[\d０-９])([\d０-９,，]+)([.．][\d０-９]*)?([^\d０-９,，.．]*)$/;
const COMMAS = /[,，]/g;

/** カンマを除き、数字を半角にする。数でなければ、そのまま返す */
export function ungroup(text: string): string {
  const [, before, whole, decimals = '', after] = NUMBER.exec(text) ?? [];
  if (before === undefined || whole === undefined || after === undefined) return text;
  return before + (whole.replace(COMMAS, '') + decimals).normalize('NFKC') + after;
}

/** 3 桁ごとにカンマを付ける。数でなければ、そのまま返す */
export function group(text: string): string {
  const [, before, whole, decimals = '', after] = NUMBER.exec(ungroup(text)) ?? [];
  if (before === undefined || whole === undefined || after === undefined) return text;
  const head = whole.slice(0, whole.length % 3);
  const groups = whole.slice(head.length).match(/\d{3}/g) ?? [];
  return before + [...(head ? [head] : []), ...groups].join(',') + decimals + after;
}

export interface Entered {
  /** 欄に入った文字 */
  readonly text: string;
  readonly caret: number;
  /** `InputEvent` の `inputType`。分からなければ空 */
  readonly how?: string;
}

/**
 * 打った後の欄の姿
 * @param shown 打つ前に欄に出ていた文字
 */
export function regroup(
  entered: Entered,
  shown: string,
): { readonly value: string; readonly text: string; readonly caret: number } {
  const { text: typed, caret: at } = withoutCommaNeighbor(entered, shown);
  const value = ungroup(typed);
  const text = group(value);
  if (text === typed) return { value, text, caret: at };
  // カンマのほかの文字は増えも減りもしないので、カーソルの前にある数で、置く所が決まる
  const count = typed.slice(0, at).replace(COMMAS, '').length;
  let caret = 0;
  for (let passed = 0; passed < count; caret += 1) if (text[caret] !== ',') passed += 1;
  return { value, text, caret };
}

/** カンマだけを消したら、付け直されて何も起きなかったように見えるので、その隣の数字を消す */
function withoutCommaNeighbor({ text, caret, how = '' }: Entered, shown: string): Entered {
  const isCommaDeleted =
    (how === '' || (how.startsWith('delete') && how !== 'deleteByCut')) &&
    shown === `${text.slice(0, caret)},${text.slice(caret)}` &&
    ungroup(shown) !== shown;
  if (!isCommaDeleted) return { text, caret };
  const start = how.endsWith('Forward') ? caret : caret - 1;
  return { text: text.slice(0, start) + text.slice(start + 1), caret: start };
}
