import { MAX_LOAN_RATE, MAX_PRICE, percentOfRate } from '@torisetsu/domain/library';

/**
 * 購入価格を読む。全角の数字、3 桁ごとのカンマ、「¥」「円」があってもよい。
 * 「12,80」のように、数を打ち間違えていそうなものは読まない
 * @returns 読めなければ undefined
 */
export function parsePrice(text: string): number | undefined {
  // 日本語のキーボードでは、¥ が \ として入ることがある
  const [, digits] =
    /^[¥\\]?\s*(\d+|\d{1,3}(?:,\d{3})+)\s*円?$/.exec(text.normalize('NFKC').trim()) ?? [];
  const price = Number(digits?.replaceAll(',', ''));
  return price <= MAX_PRICE ? price : undefined;
}

/**
 * 年利 (%) を読む。小数 3 桁まで。全角の数字と「%」があってもよい
 * @returns `Loan` の `rate`。読めなければ undefined
 */
export function parseRate(text: string): number | undefined {
  const [, whole = '', decimals = ''] =
    /^(\d{1,3})(?:\.(\d{1,3}))?\s*%?$/.exec(text.normalize('NFKC').trim()) ?? [];
  // 小数の掛け算をせずに、桁をつなぐ
  const rate = Number(`${whole}${decimals.padEnd(3, '0')}`);
  return whole !== '' && rate <= MAX_LOAN_RATE ? rate : undefined;
}

/** `parseRate` で読める形。「1.3」 */
export const rateText = (rate: number): string => String(percentOfRate(rate));
