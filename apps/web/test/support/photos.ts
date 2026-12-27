// 写真の先頭だけを持つバイト列。画素は入っていないので、ブラウザでは開けない
import type { Bytes } from '@torisetsu/crypto';

const ascii = (text: string) => Array.from(text, (character) => character.charCodeAt(0));
const uint16 = (value: number) => [value >> 8, value & 0xff];
const uint32 = (value: number) => [...uint16(value >>> 16), ...uint16(value & 0xffff)];
const little = (value: number, length: number) =>
  Array.from({ length }, (_, index) => (value >>> (index * 8)) & 0xff);

/** @param length 全体の長さ。残りは、位置ごとに違う値で埋める */
export function jpeg(width = 800, height = 600, length = 64): Bytes {
  const head = [
    ...[0xff, 0xd8, 0xff, 0xe0, ...uint16(4), 1, 1],
    ...[0xff, 0xc0, ...uint16(11), 8, ...uint16(height), ...uint16(width), 1, 1, 0x11, 0],
    ...[0xff, 0xda],
  ];
  const bytes = Uint8Array.from({ length }, (_, index) => (index * 31 + (index >> 8)) & 0xff);
  bytes.set(head);
  return bytes;
}

export const png = (width: number, height: number): Bytes =>
  Uint8Array.from([
    ...[0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a],
    ...[...uint32(13), ...ascii('IHDR'), ...uint32(width), ...uint32(height), 8, 6, 0, 0, 0],
  ]);

const riff = (kind: string, body: number[]) =>
  Uint8Array.from([
    ...ascii('RIFF'),
    0,
    0,
    0,
    0,
    ...ascii('WEBP'),
    ...ascii(kind),
    0,
    0,
    0,
    0,
    ...body,
  ]);

export const webp = {
  extended: (width: number, height: number): Bytes =>
    riff('VP8X', [0, 0, 0, 0, ...little(width - 1, 3), ...little(height - 1, 3)]),
  lossless: (width: number, height: number): Bytes =>
    riff('VP8L', [0x2f, ...little((width - 1) | ((height - 1) << 14), 4)]),
  lossy: (width: number, height: number): Bytes =>
    riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, ...little(width, 2), ...little(height, 2)]),
};

const box = (name: string, body: number[]) => [...uint32(body.length + 8), ...ascii(name), ...body];
const ispe = (width: number, height: number) =>
  box('ispe', [0, 0, 0, 0, ...uint32(width), ...uint32(height)]);

/** 小さい画像 (組の 1 枚) と、全体の大きさの両方を持つ */
export const heic = (width: number, height: number, brand = 'heic'): Bytes =>
  Uint8Array.from([
    ...box('ftyp', [...ascii(brand), 0, 0, 0, 0, ...ascii('mif1')]),
    ...box('meta', [
      ...[0, 0, 0, 0],
      ...box('iprp', box('ipco', [...ispe(512, 512), ...ispe(width, height)])),
    ]),
  ]);
