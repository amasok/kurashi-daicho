import {
  type Bytes,
  CHUNK_LENGTH,
  chunkCount,
  decryptFile,
  encryptChunk,
  generateFileKey,
  toFileKey,
} from '@torisetsu/crypto';
import type { FileType, ProductFile } from '@torisetsu/domain/library';
import { decodeBase64Url, encodeBase64Url } from './base64-url.ts';
import { isTooManyPixels, readImageHeader } from './image-header.ts';
import { isPdf } from './pdf.ts';
import {
  type FileChange,
  LibraryError,
  type LibraryStore,
  type UnsentFile,
  type VaultPlace,
} from './ports.ts';

/** 断片 1 つごとに増える大きさ。形式の版 (1) + IV (12) + 認証タグ (16) */
const SEAL_LENGTH = 29;
/** 端末にある断片を読めなかった。なくなったとは限らず、サーバーとも関わりがない */
export class UnreadableFile extends LibraryError {
  constructor() {
    super('trouble');
  }
}

/** 選んでいない書類の控えを、端末に置く量の上限 (バイト) */
export const DEVICE_FILES_LIMIT = 500_000_000;
/** 端末に置けないときに、メモリに置く量の上限 (バイト) */
const MEMORY_FILES_LIMIT = 50_000_000;

/** 暗号文の大きさの合計 */
export const encryptedBytes = (size: number): number => size + chunkCount(size) * SEAL_LENGTH;

/** 断片の数。暗号文の大きさから決まる */
export const chunksOf = ({ bytes }: UnsentFile): number =>
  Math.ceil(bytes / (CHUNK_LENGTH + SEAL_LENGTH));

/** `index` 番目の断片の、暗号文の大きさ */
export const encryptedChunkBytes = (size: number, index: number): number =>
  Math.min(CHUNK_LENGTH, size - index * CHUNK_LENGTH) + SEAL_LENGTH;

/** 端末に置けないときの、断片の置き場所。画面を閉じると消える */
export type MemoryFiles = ReturnType<typeof createMemoryFiles>;

export function createMemoryFiles() {
  /** 古く開いた順 */
  const files = new Map<string, { unsent: boolean; readonly chunks: Map<number, Bytes> }>();
  const bytesOf = ({ chunks }: { readonly chunks: Map<number, Bytes> }) =>
    [...chunks.values()].reduce((total, { length }) => total + length, 0);
  function trim(): void {
    const opened = [...files].filter(([, { unsent }]) => !unsent);
    let total = opened.reduce((sum, [, file]) => sum + bytesOf(file), 0);
    for (const [id, file] of opened) {
      if (total <= MEMORY_FILES_LIMIT) return;
      total -= bytesOf(file);
      files.delete(id);
    }
  }
  return {
    keep(id: string, index: number, chunk: Bytes, { unsent }: { unsent: boolean }): void {
      const file = files.get(id) ?? { unsent, chunks: new Map<number, Bytes>() };
      file.chunks.set(index, chunk);
      files.delete(id);
      files.set(id, file);
      if (!unsent) trim();
    },
    chunk: (id: string, index: number): Bytes | null => files.get(id)?.chunks.get(index) ?? null,
    chunksOf: (id: string): ReadonlyMap<number, Bytes> => files.get(id)?.chunks ?? new Map(),
    change: ({ sent, dropped }: FileChange): void => {
      for (const id of dropped) files.delete(id);
      for (const id of sent) {
        const file = files.get(id);
        if (file) file.unsent = false;
      }
      trim();
    },
  };
}

/** 1 つの保管庫の、暗号化したファイル。端末に置くか、置けなければメモリに置く */
export type FileShelf = ReturnType<typeof createFileShelf>;

export function createFileShelf(
  store: LibraryStore,
  place: VaultPlace,
  { memory, kept, now }: { memory: MemoryFiles; kept: () => boolean; now: () => number },
) {
  async function putOnDevice(
    id: string,
    index: number,
    chunk: Bytes,
    { unsent }: { unsent: boolean },
  ): Promise<boolean> {
    const at = now();
    const file = { id, now: at, openedAt: unsent ? null : at };
    return store.keepChunk(place, file, index, chunk).catch(() => false);
  }

  async function keep(
    id: string,
    index: number,
    chunk: Bytes,
    { unsent }: { unsent: boolean },
  ): Promise<boolean> {
    if (!kept()) {
      memory.keep(id, index, chunk, { unsent });
      return true;
    }
    const isKept = await putOnDevice(id, index, chunk, { unsent });
    if (isKept || unsent) return isKept;
    // 開いたものの控えは、端末に置けなくても、画面を閉じるまで取り直さない
    memory.keep(id, index, chunk, { unsent });
    return true;
  }

  /** 開いた日時を新しくする */
  async function touch(id: string): Promise<void> {
    if (kept()) await store.touchFile(place, id, now()).catch(() => undefined);
  }

  async function drop(ids: readonly string[]): Promise<void> {
    memory.change({ sent: [], dropped: ids });
    await store.dropFiles(place, ids).catch(() => undefined);
  }

  /**
   * この端末にある断片。なければ null。読めなかっただけのときは、なくなったことにせず、投げる。
   * 覚えない端末でも、前に覚えていたときの送信待ちのファイルが残っていることがある
   */
  async function chunk(id: string, index: number): Promise<Bytes | null> {
    const held = memory.chunk(id, index);
    if (held) return held;
    try {
      return await store.chunk(place, id, index);
    } catch {
      throw new UnreadableFile();
    }
  }

  return {
    keep,
    touch,
    drop,
    chunk,

    /**
     * 新しい ID と鍵で暗号化し、これから送るものとして置く。平文は、メモリの外に出さない
     * @returns 置けなければ null。途中まで置いたものは消す
     */
    async seal(
      plain: Bytes,
      { type, pages }: { readonly type: FileType; readonly pages: number },
    ): Promise<ProductFile | null> {
      const [id, key] = [crypto.randomUUID(), generateFileKey()];
      const size = plain.length;
      for (let index = 0; index < chunkCount(size); index += 1) {
        const from = index * CHUNK_LENGTH;
        const part = plain.subarray(from, from + CHUNK_LENGTH);
        const sealed = await encryptChunk(key, { file: id, size }, index, part);
        if (await keep(id, index, sealed, { unsent: true })) continue;
        await drop([id]);
        return null;
      }
      return { id, key: encodeBase64Url(key), type, size, pages };
    },

    /** 断片が、この端末にそろっている */
    async holds(file: UnsentFile): Promise<boolean> {
      for (let index = 0; index < chunksOf(file); index += 1) {
        if (!(await chunk(file.id, index))) return false;
      }
      return true;
    },

    /** この端末にある断片だけで開く。足りないか、開けなければ null。端末を読めなければ投げる */
    async open(file: ProductFile): Promise<Bytes | null> {
      const chunks: Bytes[] = [];
      for (let index = 0; index < chunkCount(file.size); index += 1) {
        const found = await chunk(file.id, index);
        if (!found) return null;
        chunks.push(found);
      }
      return unseal(file, chunks);
    },

    /** メモリにあるファイルを、端末に移す。置けなければ false */
    async moveToDevice(ids: readonly string[], { unsent }: { unsent: boolean }): Promise<boolean> {
      for (const id of ids) {
        for (const [index, found] of memory.chunksOf(id)) {
          if (!(await putOnDevice(id, index, found, { unsent }))) return false;
        }
      }
      memory.change({ sent: [], dropped: ids });
      return true;
    },
  };
}

/** @returns 差し替え・並べ替え・切り詰めなどがあって、開けなければ null */
export async function unseal(file: ProductFile, chunks: readonly Bytes[]): Promise<Bytes | null> {
  const key = decodeBase64Url(file.key);
  if (!key) return null;
  try {
    return await decryptFile(toFileKey(key), { file: file.id, size: file.size }, chunks);
  } catch {
    return null;
  }
}

/** 開いた中身も信用しない。先頭のバイトと画素数を確かめ、記録の形式と違うものは見せない */
export function isViewable(type: FileType, bytes: Bytes): boolean {
  if (type === 'pdf') return isPdf(bytes);
  const header = readImageHeader(bytes);
  return header?.type === 'jpeg' && !isTooManyPixels(header);
}

export const toUnsent = ({ id, size }: ProductFile): UnsentFile => ({
  id,
  bytes: encryptedBytes(size),
});
