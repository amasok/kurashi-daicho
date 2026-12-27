import * as z from 'zod';

// zod は速くするために new Function を試す。画面の CSP はそれを断り、違反として記録するので、試させない。
// 形を組み立てるときに見る設定なので、どの形よりも先に読まれるここに置く
z.config({ jitless: true });

const LETTERS = 'A-Za-z0-9_-';
// 最後の文字の余ったビットが 0 のものだけを通し、同じバイト列の書き方を 1 つにする
const LAST_LETTER = ['', '[AQgw]', '[AEIMQUYcgkosw048]'] as const;

/** ちょうど length バイトの base64url (`=` なし) */
export function base64Url(length: number) {
  const rest = length % 3;
  const full = ((length - rest) / 3) * 4 + (rest === 0 ? 0 : rest);
  return z.string().regex(new RegExp(`^[${LETTERS}]{${String(full)}}${LAST_LETTER[rest] ?? ''}$`));
}

/** min 〜 max バイトの base64url (`=` なし) */
export function base64UrlBetween(min: number, max: number) {
  const letter = `[${LETTERS}]`;
  const rest = `${letter}${LAST_LETTER[1]}|${letter}{2}${LAST_LETTER[2]}`;
  return z
    .string()
    .min(Math.ceil((min * 4) / 3))
    .max(Math.ceil((max * 4) / 3))
    .regex(new RegExp(`^(?:${letter}{4})*(?:${rest})?$`));
}

/** 端末かサーバーが乱数で作った ID (小文字の UUID v4)。受け取った文字列のまま使う */
export const idSchema = idWithError();

/** @param error 合わないときの文 */
export function idWithError(error?: string) {
  return z
    .string(error)
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, error);
}

/** 鍵の包み (61 バイト)。形式の版が 1 のものだけを受け付ける */
export const wrappedKeySchema = base64Url(61).regex(/^A[Q-Za-f]/);

/** 日時 (UNIX エポックからのミリ秒) */
export const timestampSchema = z.int().nonnegative();
