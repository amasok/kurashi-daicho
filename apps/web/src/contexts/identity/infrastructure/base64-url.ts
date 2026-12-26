import type { Bytes } from '@torisetsu/crypto';

// Uint8Array の toBase64 と fromBase64 は、まだ使えないブラウザがあるので使わない

export function toBase64Url(bytes: Bytes): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

/** 形は、packages/contract で確かめ終わっているもの */
export function fromBase64Url(text: string): Bytes {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
