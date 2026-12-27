// 招待のリンクの QR を、規格の手順で読み戻して確かめる
import { describe, expect, it } from 'vitest';
import { qrCode } from '../src/contexts/household/ui/qr.ts';

const SIZE = 41;
const LINK = `https://torisetsu.example/join#${'Ab3_-'.repeat(8)}xyz`;

const MASKS: ((row: number, column: number) => boolean)[] = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (_i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];
/** 規格の表 C.1 の、誤り訂正 M の形式の情報 */
const FORMATS = [
  '101010000010010',
  '101000100100101',
  '101111001111100',
  '101101101001011',
  '100010111111001',
  '100000011001110',
  '100111110010111',
  '100101010100000',
];

const isFrame = (i: number, j: number): boolean =>
  (i < 9 && j < 9) ||
  (i < 9 && j >= SIZE - 8) ||
  (i >= SIZE - 8 && j < 9) ||
  i === 6 ||
  j === 6 ||
  (Math.abs(i - 34) <= 2 && Math.abs(j - 34) <= 2);

/** 誤り訂正の符号に矛盾がなければ、どの根を入れても 0 になる */
function hasNoErrors(block: readonly number[]): boolean {
  const times = (a: number, b: number): number => {
    let [product, left, right] = [0, a, b];
    for (; right > 0; right >>= 1) {
      if (right & 1) product ^= left;
      left <<= 1;
      if (left > 255) left ^= 0x11d;
    }
    return product;
  };
  let root = 1;
  for (let at = 0; at < 16; at += 1) {
    if (block.reduce((sum, word) => times(sum, root) ^ word, 0) !== 0) return false;
    root = times(root, 2);
  }
  return true;
}

function read(matrix: boolean[][]): string {
  const at = (i: number, j: number) => matrix[i]?.[j] === true;
  // 形式の情報は、左上のまわりと、右上・左下の 2 か所
  const near = [0, 1, 2, 3, 4, 5, 7, 8].map((j) => at(8, j));
  near.push(...[7, 5, 4, 3, 2, 1, 0].map((i) => at(i, 8)));
  const far = Array.from({ length: 7 }, (_, k) => at(SIZE - 1 - k, 8));
  far.push(...Array.from({ length: 8 }, (_, k) => at(8, SIZE - 8 + k)));
  const textOf = (bits: boolean[]) => bits.map((bit) => (bit ? '1' : '0')).join('');
  expect(textOf(far)).toBe(textOf(near));
  const isFlipped = MASKS[FORMATS.indexOf(textOf(near))];
  if (!isFlipped) throw new Error('unknown format');

  const bits: number[] = [];
  let isUpward = true;
  for (let right = SIZE - 1; right > 0; right -= right === 8 ? 3 : 2) {
    for (let step = 0; step < SIZE; step += 1) {
      const i = isUpward ? SIZE - 1 - step : step;
      for (const j of [right, right - 1]) {
        if (!isFrame(i, j)) bits.push(at(i, j) === isFlipped(i, j) ? 0 : 1);
      }
    }
    isUpward = !isUpward;
  }
  expect(bits).toHaveLength(172 * 8 + 7);
  const words = Array.from({ length: 172 }, (_, k) =>
    bits.slice(k * 8, k * 8 + 8).reduce((word, bit) => word * 2 + bit, 0),
  );
  const blocks = [0, 1, 2, 3].map((k) => words.filter((_, index) => index % 4 === k));
  expect(blocks.every(hasNoErrors)).toBe(true);
  const data = blocks.flatMap((block) => block.slice(0, 27));
  const text = data.map((word) => word.toString(2).padStart(8, '0')).join('');
  expect(text.slice(0, 4)).toBe('0100');
  const length = parseInt(text.slice(4, 12), 2);
  const bytes = Array.from({ length }, (_, k) => parseInt(text.slice(12 + k * 8, 20 + k * 8), 2));
  return new TextDecoder().decode(new Uint8Array(bytes));
}

describe('招待のリンクの QR', () => {
  it.each([LINK, 'a', 'x'.repeat(106), '日本語でも', ''])('%j を読み戻せる', (text) => {
    const matrix = qrCode(text);
    expect(matrix).toHaveLength(SIZE);
    expect(read(matrix ?? [])).toBe(text);
  });

  it('角の印と、位置合わせの印がある', () => {
    const matrix = qrCode(LINK) ?? [];
    const cut = (i: number, j: number, size: number) =>
      matrix.slice(i, i + size).map((row) =>
        row
          .slice(j, j + size)
          .map((isDark) => (isDark ? '#' : '.'))
          .join(''),
      );
    const corner = ['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'];
    for (const [i, j] of [
      [0, 0],
      [0, SIZE - 7],
      [SIZE - 7, 0],
    ] as const) {
      expect(cut(i, j, 7)).toEqual(corner);
    }
    expect(cut(32, 32, 5)).toEqual(['#####', '#...#', '#.#.#', '#...#', '#####']);
    expect(matrix[SIZE - 8]?.[8]).toBe(true);
  });

  it('入りきらない長さなら、作らない', () => {
    expect(qrCode('x'.repeat(107))).toBeNull();
  });
});
