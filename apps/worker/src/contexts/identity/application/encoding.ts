import type { Bytes } from '@torisetsu/crypto';

export function toBase64Url(bytes: Uint8Array): string {
  return bytes.toBase64({ alphabet: 'base64url', omitPadding: true });
}

export function fromBase64Url(text: string): Bytes {
  return Uint8Array.fromBase64(text, { alphabet: 'base64url' });
}

/** 256 ビットの乱数 */
export function randomToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** トークンと Cookie の値は、ハッシュだけを置く。乱数なので、遅いハッシュは要らない */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return toBase64Url(new Uint8Array(digest));
}
