import { describe, expect, it } from 'vitest';
import type { Bytes } from './bytes.ts';
import { CHUNK_LENGTH, decryptFile, encryptChunk, type FileContext } from './file.ts';
import { generateFileKey } from './secrets.ts';

/** 前後に別のバイトがある置き場の、途中を指す形にする */
function inside(bytes: Uint8Array): Bytes {
  const buffer = new Uint8Array(bytes.length + 20).fill(0xee);
  buffer.set(bytes, 7);
  return buffer.subarray(7, 7 + bytes.length);
}

describe('ファイルの断片への細工', () => {
  const key = generateFileKey();
  const size = CHUNK_LENGTH * 2;
  const context: FileContext = { file: 'file-a', size };
  const plain = new Uint8Array(size).map((_, index) => index % 251);

  it('subarray を渡しても、指した範囲だけを暗号化して開く', async () => {
    const chunks = await Promise.all(
      [0, 1].map((index) =>
        encryptChunk(
          inside(key) as typeof key,
          context,
          index,
          inside(plain.subarray(index * CHUNK_LENGTH, (index + 1) * CHUNK_LENGTH)),
        ),
      ),
    );
    const opened = await decryptFile(key, context, chunks.map(inside));
    // 大きい配列は、toEqual で比べると遅い
    expect(opened.length === size && opened.every((byte, at) => byte === plain[at])).toBe(true);

    const [first, second] = chunks as [Bytes, Bytes];
    // 同じ長さの断片なので、長さでは分からない。番号で断る
    for (const broken of [
      [second, first],
      [first, first],
      [first],
      [first, second, second],
      [first, second.subarray(0, second.length - 1)],
    ]) {
      await expect(decryptFile(key, context, broken)).rejects.toThrow();
    }
    // 大きさを偽った文脈。断片の数が同じでも違っても開かない
    for (const lie of [
      size - 1,
      size + 1,
      CHUNK_LENGTH,
      size + CHUNK_LENGTH,
      2 ** 32 + size,
      0,
      -size,
      size + 0.5,
      Number.NaN,
    ]) {
      await expect(decryptFile(key, { ...context, size: lie }, chunks)).rejects.toThrow();
    }
    await expect(decryptFile(key, { ...context, size: CHUNK_LENGTH }, [first])).rejects.toThrow();
  });

  it('負の番号と、整数でない番号では暗号化しない', async () => {
    const chunk = plain.subarray(0, CHUNK_LENGTH);
    for (const index of [-1, 0.5, 2, Number.NaN]) {
      await expect(encryptChunk(key, context, index, chunk)).rejects.toThrow();
    }
  });
});
