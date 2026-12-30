// エージェントに渡す文と、エージェントから受け取る文。画面に出ない文字で、人の気づかない指示を混ぜさせない

/** ふつうの文なら、これだけで終わる。改行とタブは残す */
const SUSPICIOUS =
  /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Zl}\p{Zp}\u2800\u{1D159}]|[^\P{Cc}\n\t]/u;

/** 目に見えないのに、幅のある文字と、改行とタブのほかの制御文字 */
const BLANKS = /[\p{Zl}\p{Zp}\u2800\u{1D159}]|[^\P{Cc}\n\t]/gu;

/**
 * 残すもの (はじめの組) か、落とすもの。前後は、元の文で見る
 * - 絵文字をつなぐ U+200D と、見せ方を選ぶ U+FE0E・U+FE0F は、絵文字の間か後ろに 1 つだけ。
 *   数字は、囲みの数字になるときだけ
 * - 異体字セレクタは、漢字の後ろに 1 つだけ。1 つで 1 バイトを隠せるので、数にも上限を置く
 * - tag 文字は、地域の旗の 3 つの並びだけ
 */
const HIDDEN =
  /((?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]\uFE0F?)\u200D(?=\p{Extended_Pictographic})|(?<=[0-9#*])\uFE0F(?=\u20E3)|(?<=(?![0-9#*])\p{Emoji})[\uFE0E\uFE0F]|(?<=\u{1F3F4})\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F})|((?<=\p{Script=Han})[\uFE00-\uFE02\u{E0100}-\u{E01EF}])|[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}]+/gu;

/** 1 つの文に残す、漢字の異体字セレクタの数。人名や地名には足りる */
const MAX_IDEOGRAPHIC_SELECTORS = 8;

/** 画面では気づけない文字があるか。JSON にした後の全体にも使える (そこでは、制御文字は `\u00` で始まる) */
export const hasHiddenText = (text: string): boolean => SUSPICIOUS.test(text);

/**
 * 見えない文字・幅のない文字・向きを変える文字を落とす。見える文字は変えない。
 * 2 度通しても同じなので、返した文と比べるときは、両方をこれに通す
 */
export function agentText(text: string): string {
  if (!hasHiddenText(text)) return text;
  let selectors = 0;
  // 対のないサロゲートの間を落とすと、つながって、見えない文字ができることがある。先に U+FFFD にする
  return text
    .toWellFormed()
    .replace(HIDDEN, (_, kept: string | undefined, selector: string | undefined) => {
      if (selector === undefined) return kept ?? '';
      selectors += 1;
      return selectors <= MAX_IDEOGRAPHIC_SELECTORS ? selector : '';
    })
    .replace(BLANKS, ' ');
}

/** 番号が続くもの。口座や会員の番号とみなす。区切りには、ハイフンの代わりに入りやすい記号と長音も数える */
const LONG_NUMBER = /\p{Nd}(?:[\s\p{Pd}\u2212ーｰ_./・･,，()（）]*\p{Nd}){5,}/u;
export const hasLongNumber = (text: string): boolean => LONG_NUMBER.test(text);

/** 渡された文が、エージェントに見せた形と同じなら、いまの文のままにする。見えない文字だけの違いで書き換えない */
export const sameToAgent = <Given>(given: Given, current: unknown): Given =>
  typeof given === 'string' && typeof current === 'string' && agentText(current).trim() === given
    ? (current as Given & string)
    : given;
