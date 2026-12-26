import { type Bytes, encodeFields, uint32, utf8 } from './bytes.ts';
import { CryptoError } from './error.ts';
import { FORMAT_VERSION, open, seal } from './seal.ts';
import { type FileKey, importAesKey, type PlainBytes } from './secrets.ts';

/** 断片の長さ (4 MiB)。最後だけ短くてよい。変えると、いまあるファイルがすべて開けなくなる */
export const CHUNK_LENGTH = 4_194_304;

/** どのファイルか。サーバーの返事ではなく、記録の中の値を渡す */
export interface FileContext {
  /** ファイルの ID */
  readonly file: string;
  /** 元の大きさ (バイト) */
  readonly size: number;
}

/** 断片の数。空のファイルは受け付けない */
export function chunkCount(size: number): number {
  if (!Number.isSafeInteger(size) || size <= 0) throw new CryptoError('invalid-input');
  return Math.ceil(size / CHUNK_LENGTH);
}

/** 断片を 1 つ暗号化する。index は 0 から。形式の版 (1 バイト) + IV (12) + 暗号文 + 認証タグ (16) を返す */
export async function encryptChunk(
  fileKey: FileKey,
  context: FileContext,
  index: number,
  plaintext: PlainBytes,
): Promise<Bytes> {
  const additionalData = chunkAdditionalData(context, index);
  if (plaintext.length !== chunkLength(context.size, index)) throw new CryptoError('invalid-input');
  return seal(await importAesKey(fileKey), additionalData, plaintext);
}

/**
 * 番号の順に並べた断片をすべて開き、元のファイルに戻す。
 * 数と、それぞれの長さが元の大きさに合わなければ断るので、一部だけを返すことはない。
 */
export async function decryptFile(
  fileKey: FileKey,
  context: FileContext,
  chunks: readonly Bytes[],
): Promise<Bytes> {
  if (chunks.length !== chunkCount(context.size)) throw new CryptoError('invalid-input');
  const key = await importAesKey(fileKey);
  const file = new Uint8Array(context.size);
  for (const [index, chunk] of chunks.entries()) {
    const length = chunkLength(context.size, index);
    const plaintext = await open(key, chunkAdditionalData(context, index), chunk, length);
    file.set(plaintext, index * CHUNK_LENGTH);
  }
  return file;
}

export function chunkAdditionalData({ file, size }: FileContext, index: number): Bytes {
  const count = chunkCount(size);
  if (index >= count) throw new CryptoError('invalid-input');
  return encodeFields(
    utf8('torisetsu/file-chunk'),
    uint32(FORMAT_VERSION),
    utf8(file),
    uint32(index),
    uint32(count),
    uint32(size),
  );
}

function chunkLength(size: number, index: number): number {
  return Math.min(CHUNK_LENGTH, size - index * CHUNK_LENGTH);
}
