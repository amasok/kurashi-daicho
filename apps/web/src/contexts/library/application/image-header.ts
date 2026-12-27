import type { Bytes } from '@torisetsu/crypto';

export type ImageType = 'jpeg' | 'png' | 'webp' | 'heic';

export interface ImageHeader {
  readonly type: ImageType;
  readonly width: number;
  readonly height: number;
}

/** 開いてよい画素数の上限。小さいファイルが巨大な画像に広がり、端末が止まるのを防ぐ */
export const MAX_PIXELS = 50_000_000;
/** 画素数を読むのに使う、先頭の長さ (バイト)。カメラの写真は、前に大きな付け足しを持つことがある */
export const HEADER_BYTES = 4 * 1024 * 1024;

/**
 * 先頭のバイトだけで、受け付ける写真かを見分け、展開する前に縦横の画素数を読む。拡張子と種類の申告は見ない
 * @returns 受け付けない形式か、画素数を読めなければ null
 */
export function readImageHeader(bytes: Bytes): ImageHeader | null {
  try {
    const found = readJpeg(bytes) ?? readPng(bytes) ?? readWebp(bytes) ?? readHeic(bytes);
    return found && found.width > 0 && found.height > 0 ? found : null;
  } catch (error) {
    // 途中で終わっている
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export const isTooManyPixels = ({ width, height }: ImageHeader): boolean =>
  width * height > MAX_PIXELS;

const viewOf = (bytes: Bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function startsWith(bytes: Bytes, prefix: readonly number[], at = 0): boolean {
  return prefix.every((byte, index) => bytes[at + index] === byte);
}

const textAt = (bytes: Bytes, at: number): string =>
  String.fromCharCode(...bytes.subarray(at, at + 4));

function readJpeg(bytes: Bytes): ImageHeader | null {
  if (!startsWith(bytes, [0xff, 0xd8, 0xff])) return null;
  const view = viewOf(bytes);
  let at = 2;
  for (;;) {
    while (view.getUint8(at) !== 0xff) at += 1;
    while (view.getUint8(at) === 0xff) at += 1;
    const marker = view.getUint8(at);
    at += 1;
    // 長さを持たない印
    if (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    // 画素の始まりか、終わりまで来た
    if (marker === 0xda || marker === 0xd9) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      return { type: 'jpeg', height: view.getUint16(at + 3), width: view.getUint16(at + 5) };
    }
    at += Math.max(2, view.getUint16(at));
  }
}

function readPng(bytes: Bytes): ImageHeader | null {
  if (!startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return null;
  if (textAt(bytes, 12) !== 'IHDR') return null;
  const view = viewOf(bytes);
  return { type: 'png', width: view.getUint32(16), height: view.getUint32(20) };
}

function readWebp(bytes: Bytes): ImageHeader | null {
  if (textAt(bytes, 0) !== 'RIFF' || textAt(bytes, 8) !== 'WEBP') return null;
  const view = viewOf(bytes);
  const uint24 = (at: number) => view.getUint16(at, true) + view.getUint8(at + 2) * 0x10000;
  switch (textAt(bytes, 12)) {
    case 'VP8X':
      return { type: 'webp', width: uint24(24) + 1, height: uint24(27) + 1 };
    case 'VP8L': {
      if (view.getUint8(20) !== 0x2f) return null;
      const size = view.getUint32(21, true);
      return { type: 'webp', width: (size & 0x3fff) + 1, height: ((size >>> 14) & 0x3fff) + 1 };
    }
    case 'VP8 ':
      if (!startsWith(bytes, [0x9d, 0x01, 0x2a], 23)) return null;
      return {
        type: 'webp',
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    default:
      return null;
  }
}

const HEIC_BRANDS = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx'];

/** HEIC は箱の入れ子。画像を組にして持つので、いちばん大きい大きさを取る */
function readHeic(bytes: Bytes): ImageHeader | null {
  if (textAt(bytes, 4) !== 'ftyp') return null;
  const [type] = boxesIn(bytes, 0, bytes.length);
  if (!type) return null;
  const brands: string[] = [];
  for (let at = type.start; at + 4 <= type.end; at += 4) brands.push(textAt(bytes, at));
  if (!brands.some((brand) => HEIC_BRANDS.includes(brand))) return null;
  const view = viewOf(bytes);
  const sizes = find(bytes, { start: 0, end: bytes.length }, ['meta', 'iprp', 'ipco', 'ispe']).map(
    ({ start }) => ({ width: view.getUint32(start + 4), height: view.getUint32(start + 8) }),
  );
  if (sizes.length === 0) return null;
  const [largest] = sizes.sort((a, b) => b.width * b.height - a.width * a.height);
  return largest ? { type: 'heic', ...largest } : null;
}

interface Box {
  readonly start: number;
  readonly end: number;
}

function find(bytes: Bytes, within: Box, path: readonly string[]): Box[] {
  const [name, ...rest] = path;
  return boxesIn(bytes, within.start, within.end)
    .filter((box) => box.name === name)
    .flatMap((box) => {
      if (rest.length === 0) return [box];
      // meta だけは、中身の前に版と印が付く
      const start = name === 'meta' ? box.start + 4 : box.start;
      return find(bytes, { start, end: box.end }, rest);
    });
}

function boxesIn(bytes: Bytes, from: number, end: number): (Box & { readonly name: string })[] {
  const view = viewOf(bytes);
  const boxes = [];
  let at = from;
  while (at + 8 <= end) {
    const size = view.getUint32(at);
    // 0 は終わりまで。1 は大きい箱で、写真の情報には使われない
    const next = size === 0 ? end : at + size;
    if (size !== 0 && size < 8) break;
    boxes.push({ name: textAt(bytes, at + 4), start: at + 8, end: Math.min(next, end) });
    at = next;
  }
  return boxes;
}
