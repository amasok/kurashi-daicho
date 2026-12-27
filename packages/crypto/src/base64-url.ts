import type { Bytes } from './bytes.ts';

/** `=` なしの base64url にする */
export function encodeBase64Url(bytes: Bytes): string {
  const base64 = btoa(String.fromCharCode(...bytes));
  return base64.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/**
 * ちょうど length バイトの base64url を読む。形が違えば undefined。
 * 余ったビットが 0 のものだけを通し、同じバイト列の書き方を 1 つにする。
 */
export function decodeBase64Url(text: string, length: number): Bytes | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length !== Math.ceil((length * 4) / 3)) {
    return undefined;
  }
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = Uint8Array.from(binary, (letter) => letter.charCodeAt(0));
  return encodeBase64Url(bytes) === text ? bytes : undefined;
}
