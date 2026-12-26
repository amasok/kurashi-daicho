// テストだけが使う道具
import type { Bytes } from './bytes.ts';

export function hex(text: string): Bytes {
  return Uint8Array.from(text.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** first から 1 ずつ増える length バイト */
export function sequence(length: number, first = 0): Bytes {
  return Uint8Array.from({ length }, (_, index) => first + index);
}

/** 1 バイトだけ変えた写し */
export function flip(bytes: Bytes, index: number): Bytes {
  return bytes.map((byte, at) => (at === index ? byte ^ 1 : byte));
}
