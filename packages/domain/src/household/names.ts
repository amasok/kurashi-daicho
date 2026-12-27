import { isVisible, oneLine } from '../library/index.ts';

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

/** 見えない文字を除くと、画面が使う言葉と同じ。見分けられるように、何かを添えて出す */
export const looksLikeWord = (name: string, word: string): boolean =>
  name.normalize('NFKC').replace(/[\p{Default_Ignorable_Code_Point}\s\u2800]/gu, '') === word;
