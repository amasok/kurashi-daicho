import { CryptoError } from './error.ts';

export type Bytes = Uint8Array<ArrayBuffer>;

const MAX_UINT32 = 0xffff_ffff;

export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length));
}

export async function sha256(data: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

export function concatBytes(...parts: Bytes[]): Bytes {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

/** 4 バイトのビッグエンディアン */
export function uint32(value: number): Bytes {
  if (!Number.isInteger(value) || value < 0 || value > MAX_UINT32) {
    throw new CryptoError('invalid-input');
  }
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

/** 1 から始まる版。0 は、入れ忘れとみなして断る */
export function versionNumber(value: number): Bytes {
  if (value === 0) throw new CryptoError('invalid-input');
  return uint32(value);
}

/**
 * 空の文字列は、入れ忘れとみなして断る。
 * 対になっていないサロゲートは、UTF-8 にすると別の文字列と同じバイト列になるので断る。
 */
export function utf8(text: string): Bytes {
  if (text === '' || !text.isWellFormed()) throw new CryptoError('invalid-input');
  return new TextEncoder().encode(text);
}

/** 項目ごとに長さを前に付けてつなぐ。項目の切れ目を動かした別の組が、同じバイト列にならない */
export function encodeFields(...fields: Bytes[]): Bytes {
  return concatBytes(...fields.flatMap((field) => [uint32(field.length), field]));
}

/** 違う所の位置によって、かかる時間が変わらない比較。長さは秘密にしない */
export function equalInConstantTime(a: Bytes, b: Bytes): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  a.forEach((byte, index) => {
    difference |= byte ^ (b[index] ?? 0);
  });
  return difference === 0;
}
