import {
  isPaymentAmount,
  isUnitPrice,
  MAX_LOAN_RATE,
  MAX_PRICE,
  percentOfRate,
} from '@torisetsu/domain/library';
import { type Currency, isUsdSen } from '@torisetsu/domain/rates';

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
 * 数を読む。小数は、ふつう 4 桁まで。全角の数字と、3 桁ごとのカンマがあってもよい。小数の計算をしないので、誤差は出ない
 * @returns 読めなければ undefined。上限は、使う所で確かめる
 */
export function parseDecimal(text: string, digits = 4): number | undefined {
  const [, whole, decimals = ''] =
    /^(\d+|\d{1,3}(?:,\d{3})+)(\.\d+)?$/.exec(text.normalize('NFKC').trim()) ?? [];
  return whole === undefined || decimals.length > digits + 1
    ? undefined
    : Number(whole.replaceAll(',', '') + decimals);
}

/** 率 (%) を読む。後ろに「%」があってもよい。決まりは `parseDecimal` と同じ */
export const parsePercent = (text: string): number | undefined =>
  // 後ろの空白は正規表現で外さない。`\s*%$` は、長い空白で、長さの 2 乗の時間がかかる
  parseDecimal(text.trim().replace(/[%％]$/, ''));

/** 額に付けてもよい印。ほかの通貨の印が付いていれば、数だけを読み取らない */
const MARKS: Readonly<Record<Currency, readonly [before: RegExp, after: RegExp]>> = {
  jpy: [/^[¥\\]\s*/, /円$/],
  usd: [/^\$\s*/, /ドル$/],
};

/** 額を読む。「¥」「円」、ドルなら「$」「ドル」があってもよい。上限は、使う所で確かめる */
export function parseMoney(text: string, currency: Currency, digits = 4): number | undefined {
  const [before, after] = MARKS[currency];
  return parseDecimal(text.normalize('NFKC').trim().replace(before, '').replace(after, ''), digits);
}

/** 1 株や 1 g の値段を読む */
export function parseUnitPrice(text: string, currency: Currency = 'jpy'): number | undefined {
  const price = parseMoney(text, currency);
  return isUnitPrice(price) ? price : undefined;
}

/** 続く支払いの額を読む。円は `parsePrice` と同じで、ドルは小数 2 桁まで */
export function parsePayment(text: string, currency: Currency = 'jpy'): number | undefined {
  if (currency === 'jpy') return parsePrice(text);
  const [before, after] = MARKS.usd;
  const amount = parseDecimal(text.normalize('NFKC').trim().replace(before, '').replace(after, ''));
  return isPaymentAmount(amount, 'usd') ? amount : undefined;
}
/** `parsePayment` で読める形。「20」「12.50」 */
export const paymentText = (amount: number): string =>
  Number.isInteger(amount) ? String(amount) : amount.toFixed(2);

/** 記録に入れる通貨。円なら、項目ごと入れない */
export const currencyPart = (currency: Currency | undefined): { readonly currency?: Currency } =>
  currency === 'usd' ? { currency } : {};

/**
 * 1 ドルの円を読む。小数 2 桁まで
 * @returns 銭の整数。読めないか、範囲の外なら undefined
 */
export function parseUsdRate(text: string): number | undefined {
  const [, whole = '', decimals = ''] =
    /^[¥\\]?\s*(\d{1,3}|1,000|1000)(?:\.(\d{1,2}))?\s*円?$/.exec(text.normalize('NFKC').trim()) ??
    [];
  // 小数の掛け算をせずに、桁をつなぐ
  const sen = Number(`${whole.replace(',', '')}${decimals.padEnd(2, '0')}`);
  return whole !== '' && isUsdSen(sen) ? sen : undefined;
}
/** `parseUsdRate` で読める形。「162.79」 */
export const usdRateText = (sen: number): string => (sen / 100).toFixed(2);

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
