import { isVisible, oneLine, visibleText } from '../library/index.ts';

/** 保管庫の名前と、メンバーに見せる人の名前の長さの上限 */
export const MAX_HOUSEHOLD_NAME_LENGTH = 40;

/**
 * 入れた名前を、置く形にする。保管庫の名前と人の名前で同じ決まり。
 * @returns 決まりに合わなければ undefined
 */
export function parseHouseholdName(input: string): string | undefined {
  const name = oneLine(input).trim();
  return name.length <= MAX_HOUSEHOLD_NAME_LENGTH && isVisible(name) ? name : undefined;
}

/**
 * 届いた名前を、画面に出す形にする。ほかの人の端末が書いたものなので、決まりに合うとは限らない。
 * @returns 目に見える文字がなければ undefined
 */
export function shownHouseholdName(text: string): string | undefined {
  // 長さで切ると、文字が途中で割れることがある
  const name = oneLine(text)
    .trim()
    .slice(0, MAX_HOUSEHOLD_NAME_LENGTH)
    .replace(/\p{Surrogate}/gu, '')
    .trim();
  return isVisible(name) ? name : undefined;
}

/** 見えない文字と、全角と半角のような書き方の違いを除いた名前 */
const comparedName = (name: string | null): string => visibleText(name ?? '').normalize('NFKC');

/** 画面が使う言葉と同じに見える。見分けられるように、何かを添えて出す */
export const looksLikeWord = (name: string, word: string): boolean => comparedName(name) === word;

/** 2 つの名前が同じに見える。見分けられるように、日付などを添えて出す。どちらも開けない名前なら、同じとする */
export const looksSame = (a: string | null, b: string | null): boolean =>
  comparedName(a) === comparedName(b);
