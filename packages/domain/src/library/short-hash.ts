/** `careId` と同じ長さの、16 進の 12 文字 (FNV-1a)。1 つの記録の中で重ならなければよく、秘密には使わない */
export function shortHash(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const letter of text) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(letter.codePointAt(0) ?? 0)) * 0x100000001b3n);
  }
  return BigInt.asUintN(48, hash ^ (hash >> 48n))
    .toString(16)
    .padStart(12, '0');
}
