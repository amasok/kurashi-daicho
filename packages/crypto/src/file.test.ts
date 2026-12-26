import { beforeAll, describe, expect, it } from 'vitest';
import type { Bytes } from './bytes.ts';
import {
  CHUNK_LENGTH,
  chunkAdditionalData,
  chunkCount,
  decryptFile,
  encryptChunk,
  type FileContext,
} from './file.ts';
import { type FileKey, generateFileKey, toFileKey } from './secrets.ts';
import { flip, hex, sequence, toHex } from './test-support.ts';

const key = toFileKey(sequence(32, 0x40));
const header = new TextEncoder().encode('%PDF-');

/** 断片ごとに違う中身のファイル */
function fileOf(size: number): Bytes {
  const file = new Uint8Array(size);
  for (let index = 0; index < chunkCount(size); index++) {
    file.fill(index + 1, index * CHUNK_LENGTH, (index + 1) * CHUNK_LENGTH);
  }
  return file;
}

function encryptFile(fileKey: FileKey, context: FileContext, file: Bytes): Promise<Bytes[]> {
  return Promise.all(
    Array.from({ length: chunkCount(file.length) }, (_, index) =>
      encryptChunk(
        fileKey,
        context,
        index,
        file.subarray(index * CHUNK_LENGTH, (index + 1) * CHUNK_LENGTH),
      ),
    ),
  );
}

// 期待する値は、別の実装 (Python と Node.js の OpenSSL) で計算した。IV は a5 を 12 個。
// 変わったら、いまあるファイルが開けなくなる。
describe('既知の値', () => {
  it('前に作ったファイルを開ける', async () => {
    const encrypted = hex('01a5a5a5a5a5a5a5a5a5a5a5a5c61329ea9b805b52c0c8a9f1b492f187a18ff18cf1');
    const file = await decryptFile(key, { file: 'file-1', size: 5 }, [encrypted]);
    expect(toHex(file)).toBe(toHex(header));
  });

  it('追加の認証データの形が変わらない', () => {
    expect(toHex(chunkAdditionalData({ file: 'file-1', size: 4_194_309 }, 1))).toBe(
      '00000014746f726973657473752f66696c652d6368756e6b' +
        '0000000400000001' +
        '0000000666696c652d31' +
        '0000000400000001' +
        '0000000400000002' +
        '0000000400400005',
    );
  });
});

describe('断片の数', () => {
  it.each([
    [1, 1],
    [CHUNK_LENGTH - 1, 1],
    [CHUNK_LENGTH, 1],
    [CHUNK_LENGTH + 1, 2],
    [30_000_000, 8],
  ])('%i バイトは %i 個', (size, count) => {
    expect(chunkCount(size)).toBe(count);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('%s バイトを断る', (size) => {
    expect(() => chunkCount(size)).toThrow('invalid-input');
  });
});

describe('暗号化する', () => {
  it('ちょうど断片の長さのファイルも、開くと元に戻る', async () => {
    const context = { file: 'file-1', size: CHUNK_LENGTH };
    const file = fileOf(context.size);
    const chunks = await encryptFile(key, context, file);
    expect(chunks.map((chunk) => chunk.length)).toEqual([CHUNK_LENGTH + 29]);
    expect(await sameBytes(await decryptFile(key, context, chunks), file)).toBe(true);
  });

  it('鍵はファイルごとに違い、32 バイトだけを受け取る', () => {
    expect(generateFileKey()).toHaveLength(32);
    expect(toHex(generateFileKey())).not.toBe(toHex(generateFileKey()));
    expect(() => toFileKey(sequence(16))).toThrow('invalid-input');
  });

  it('大きさに合わない断片と、範囲の外の番号を断る', async () => {
    const context = { file: 'file-1', size: 5 };
    for (const [index, length] of [
      [0, 4],
      [0, 6],
      [0, 0],
      [1, 5],
      [-1, 5],
      [0.5, 5],
    ] as const) {
      await expect(encryptChunk(key, context, index, sequence(length))).rejects.toThrow(
        'invalid-input',
      );
    }
    await expect(
      encryptChunk(key, { file: 'file-1', size: 0 }, 0, new Uint8Array(0)),
    ).rejects.toThrow('invalid-input');
    await expect(encryptChunk(key, { file: '', size: 5 }, 0, header)).rejects.toThrow(
      'invalid-input',
    );
  });
});

describe('いたずらや事故', () => {
  const context: FileContext = { file: 'file-1', size: 2 * CHUNK_LENGTH + 5 };
  const file = fileOf(context.size);
  let first: Bytes, second: Bytes, last: Bytes;
  beforeAll(async () => {
    [first, second, last] = (await encryptFile(key, context, file)) as [Bytes, Bytes, Bytes];
  });

  it('3 つの断片は、順に並べれば元に戻る', async () => {
    const opened = await decryptFile(key, context, [first, second, last]);
    expect(await sameBytes(opened, file)).toBe(true);
  });

  it('並べ替えを断る', async () => {
    await expect(decryptFile(key, context, [second, first, last])).rejects.toThrow(
      'decryption-failed',
    );
  });

  it('欠け・重なり・余りを断る', async () => {
    for (const chunks of [
      [],
      [first, last],
      [first, second],
      [first, second, last, last],
      [first, second, second],
    ]) {
      await expect(decryptFile(key, context, chunks)).rejects.toThrow('invalid-input');
    }
    await expect(decryptFile(key, context, [first, first, last])).rejects.toThrow(
      'decryption-failed',
    );
  });

  it('後ろを切り詰めたものを、大きさを偽っても断る', async () => {
    await expect(decryptFile(key, context, [first, second, last.slice(0, -1)])).rejects.toThrow(
      'invalid-input',
    );
    const shorter = { ...context, size: 2 * CHUNK_LENGTH };
    await expect(decryptFile(key, shorter, [first, second])).rejects.toThrow('decryption-failed');
  });

  it('別のファイルとの差し替えを、鍵か ID のどちらが違っても断る', async () => {
    const small = { file: 'file-1', size: 5 };
    const chunk = await encryptChunk(key, small, 0, header);
    await expect(decryptFile(key, { ...small, file: 'file-2' }, [chunk])).rejects.toThrow(
      'decryption-failed',
    );
    await expect(decryptFile(generateFileKey(), small, [chunk])).rejects.toThrow(
      'decryption-failed',
    );
  });

  it('どの 1 バイトを変えても断る', async () => {
    const small = { file: 'file-1', size: 5 };
    const chunk = await encryptChunk(key, small, 0, header);
    for (let index = 0; index < chunk.length; index++) {
      await expect(decryptFile(key, small, [flip(chunk, index)])).rejects.toThrow(
        index === 0 ? 'unsupported-format' : 'decryption-failed',
      );
    }
  });
});

/** 大きいバイト列は、toEqual で比べると遅い */
async function sameBytes(a: Bytes, b: Bytes): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map((bytes) => crypto.subtle.digest('SHA-256', bytes)));
  return toHex(new Uint8Array(x ?? [])) === toHex(new Uint8Array(y ?? []));
}
