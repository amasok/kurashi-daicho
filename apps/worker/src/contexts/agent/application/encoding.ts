import type { Bytes } from '@torisetsu/crypto';

export function toBase64Url(bytes: Uint8Array): string {
  return bytes.toBase64({ alphabet: 'base64url', omitPadding: true });
}

export function fromBase64Url(text: string): Bytes {
  return Uint8Array.fromBase64(text, { alphabet: 'base64url' });
}
