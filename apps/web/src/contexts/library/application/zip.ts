import type { Bytes } from '@torisetsu/crypto';

// 縮めずにまとめるだけの ZIP。写真と PDF は、もう縮めてある

/** 名前が UTF-8 */
const UTF8_NAMES = 0x0800;
const VERSION = 20;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

export function crc32(bytes: Bytes): number {
  let value = 0xffffffff;
  for (const byte of bytes) value = (CRC_TABLE[(value ^ byte) & 0xff] ?? 0) ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

/** 決まった長さの数を、下の桁から並べる */
function numbers(...fields: readonly (readonly [length: 2 | 4, value: number])[]): Bytes {
  const bytes = new Uint8Array(fields.reduce((total, [length]) => total + length, 0));
  const view = new DataView(bytes.buffer);
  let at = 0;
  for (const [length, value] of fields) {
    if (length === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += length;
  }
  return bytes;
}

/** ZIP の日時は、2 秒ごとの、端末の時差での時刻 */
function dosTime(at: Date): number {
  const date = ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1);
  return ((date << 16) | time) >>> 0;
}

/** 1 つの ZIP を作る。4 GB より小さいものだけに使う */
export function createZip(at: Date) {
  const time = dosTime(at);
  // 入れた分は Blob に移し、メモリに溜めない
  const parts: Blob[] = [];
  const index: Bytes[] = [];
  let size = 0;
  let count = 0;
  return {
    /** @param name 使える文字だけの名前。フォルダは `/` で分ける */
    add(name: string, bytes: Bytes): void {
      const path = new TextEncoder().encode(name);
      const common = numbers(
        [2, VERSION],
        [2, UTF8_NAMES],
        [2, 0],
        [4, time],
        [4, crc32(bytes)],
        [4, bytes.length],
        [4, bytes.length],
        [2, path.length],
        [2, 0],
      );
      index.push(
        numbers([4, 0x02014b50], [2, VERSION]),
        common,
        numbers([2, 0], [2, 0], [2, 0], [4, 0], [4, size]),
        path,
      );
      const entry = new Blob([numbers([4, 0x04034b50]), common, path, bytes]);
      parts.push(entry);
      size += entry.size;
      count += 1;
    },
    count: (): number => count,
    finish(): Blob {
      const length = index.reduce((total, part) => total + part.length, 0);
      const end = numbers(
        [4, 0x06054b50],
        [2, 0],
        [2, 0],
        [2, count],
        [2, count],
        [4, length],
        [4, size],
        [2, 0],
      );
      return new Blob([...parts, ...index, end], { type: 'application/zip' });
    },
  };
}
