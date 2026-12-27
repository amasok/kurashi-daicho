// 招待のリンクの QR。形を 1 つに決めた (バイトモード、版 6、誤り訂正 M)、小さな実装。
// リンクの長さは決まっているので、版を選ぶ仕組みは要らない

const SIZE = 41;
const BLOCKS = 4;
const DATA_PER_BLOCK = 27;
const CHECK_PER_BLOCK = 16;
const DATA = BLOCKS * DATA_PER_BLOCK;
/** モードと長さで 12 ビット使う */
const MAX_BYTES = DATA - 2;
/** 位置合わせの印の中心 */
const ALIGNMENT = 34;

type Matrix = (boolean | null)[][];

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** @returns 黒いところが true の、行ごとの並び。余白は含まない。長すぎれば null */
export function qrCode(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_BYTES) return null;
  const words = withChecks(toWords(bytes));
  const frame = drawFrame();
  const candidates = MASKS.map((isFlipped, mask) => {
    const matrix = frame.map((row) => [...row]);
    drawFormat(matrix, mask);
    drawWords(matrix, words, isFlipped);
    return matrix.map((row) => row.map(Boolean));
  });
  // 読み取りにくい並びが、いちばん少ないものを選ぶ
  const penalties = candidates.map(penaltyOf);
  return candidates[penalties.indexOf(Math.min(...penalties))] ?? null;
}

function toWords(bytes: Uint8Array): number[] {
  const bits = [
    ...bitsOf(0b0100, 4),
    ...bitsOf(bytes.length, 8),
    ...[...bytes].flatMap((byte) => bitsOf(byte, 8)),
  ];
  bits.push(...bitsOf(0, Math.min(4, DATA * 8 - bits.length)));
  while (bits.length % 8 !== 0) bits.push(0);
  const words: number[] = [];
  for (let at = 0; at < bits.length; at += 8) {
    words.push(bits.slice(at, at + 8).reduce((word, bit) => (word << 1) | bit, 0));
  }
  for (let pad = 0xec; words.length < DATA; pad ^= 0xec ^ 0x11) words.push(pad);
  return words;
}

const bitsOf = (value: number, length: number): number[] =>
  Array.from({ length }, (_, at) => (value >>> (length - 1 - at)) & 1);

/** 誤り訂正の符号を足して、ブロックを 1 つずつ交互に並べる */
function withChecks(words: readonly number[]): number[] {
  const blocks = Array.from({ length: BLOCKS }, (_, at) =>
    words.slice(at * DATA_PER_BLOCK, (at + 1) * DATA_PER_BLOCK),
  );
  const checks = blocks.map(checkOf);
  const interleave = (parts: readonly (readonly number[])[], length: number) =>
    Array.from({ length }, (_, at) => parts.map((part) => part[at] ?? 0)).flat();
  return [...interleave(blocks, DATA_PER_BLOCK), ...interleave(checks, CHECK_PER_BLOCK)];
}

/** GF(256) の掛け算 */
function multiply(a: number, b: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit -= 1) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    product ^= ((b >>> bit) & 1) * a;
  }
  return product;
}

/** Reed-Solomon の符号 */
function checkOf(block: readonly number[]): number[] {
  let divisor = [1];
  for (let degree = 0, root = 1; degree < CHECK_PER_BLOCK; degree += 1) {
    const before = divisor;
    const factor = root;
    divisor = [...before, 0].map(
      (value, at) => value ^ (at === 0 ? 0 : multiply(before[at - 1] ?? 0, factor)),
    );
    root = multiply(root, 2);
  }
  let rest = Array.from({ length: CHECK_PER_BLOCK }, () => 0);
  for (const word of block) {
    const factor = word ^ (rest[0] ?? 0);
    rest = [...rest.slice(1), 0].map((value, at) => value ^ multiply(divisor[at + 1] ?? 0, factor));
  }
  return rest;
}

/** 中身によらない模様。null は、まだ決めていないところ */
function drawFrame(): Matrix {
  const matrix: Matrix = Array.from({ length: SIZE }, () =>
    Array.from({ length: SIZE }, () => null),
  );
  for (let at = 0; at < SIZE; at += 1) {
    set(matrix, at, 6, at % 2 === 0);
    set(matrix, 6, at, at % 2 === 0);
  }
  // 角の印と、その周りの白い帯
  for (const [cx, cy] of [
    [3, 3],
    [SIZE - 4, 3],
    [3, SIZE - 4],
  ] as const) {
    drawSquare(matrix, cx, cy, 4, (distance) => distance !== 2 && distance !== 4);
  }
  drawSquare(matrix, ALIGNMENT, ALIGNMENT, 2, (distance) => distance !== 1);
  return matrix;
}

function drawSquare(
  matrix: Matrix,
  cx: number,
  cy: number,
  radius: number,
  isDark: (distance: number) => boolean,
): void {
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      const isInside = cx + dx >= 0 && cx + dx < SIZE && cy + dy >= 0 && cy + dy < SIZE;
      if (isInside) set(matrix, cx + dx, cy + dy, isDark(Math.max(Math.abs(dx), Math.abs(dy))));
    }
  }
}

function set(matrix: Matrix, x: number, y: number, isDark: boolean): void {
  const row = matrix[y];
  if (row) row[x] = isDark;
}

/** 誤り訂正の強さ (M は 00) とマスクの番号。2 か所に同じものを置く */
function drawFormat(matrix: Matrix, mask: number): void {
  let rest = mask;
  for (let step = 0; step < 10; step += 1) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
  const bits = ((mask << 10) | rest) ^ 0x5412;
  const bit = (at: number) => ((bits >>> at) & 1) === 1;
  for (let at = 0; at < 15; at += 1) {
    // 左上の印のまわり。時間の模様の列と行は飛ばす
    if (at < 8) set(matrix, 8, at < 6 ? at : at + 1, bit(at));
    else set(matrix, at === 8 ? 7 : 14 - at, 8, bit(at));
    if (at < 8) set(matrix, SIZE - 1 - at, 8, bit(at));
    else set(matrix, 8, SIZE - 15 + at, bit(at));
  }
  set(matrix, 8, SIZE - 8, true);
}

/** 右下から、2 列ずつ、上下に折り返して置く */
function drawWords(
  matrix: Matrix,
  words: readonly number[],
  isFlipped: (x: number, y: number) => boolean,
): void {
  const bits = words.flatMap((word) => bitsOf(word, 8));
  let next = 0;
  let isUpward = true;
  for (let right = SIZE - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < SIZE; step += 1) {
      const y = isUpward ? SIZE - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (matrix[y]?.[x] !== null) continue;
        // 余ったところは 0
        set(matrix, x, y, (bits[next] === 1) !== isFlipped(x, y));
        next += 1;
      }
    }
    isUpward = !isUpward;
  }
}

function penaltyOf(matrix: readonly (readonly boolean[])[]): number {
  const columns = matrix.map((_, x) => matrix.map((row) => row[x] ?? false));
  let penalty = 0;
  for (const line of [...matrix, ...columns]) {
    const text = line.map((isDark) => (isDark ? '1' : '0')).join('');
    for (const [run] of text.matchAll(/0{5,}|1{5,}/g)) penalty += run.length - 2;
    // 角の印に似た並び
    penalty += 40 * [...text.matchAll(/(?=10111010000|00001011101)/g)].length;
  }
  let dark = 0;
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const isDark = matrix[y]?.[x];
      if (isDark) dark += 1;
      const isSame = [matrix[y]?.[x + 1], matrix[y + 1]?.[x], matrix[y + 1]?.[x + 1]].every(
        (other) => other === isDark,
      );
      if (isSame) penalty += 3;
    }
  }
  return penalty + 10 * Math.floor(Math.abs((dark * 100) / SIZE ** 2 - 50) / 5);
}
