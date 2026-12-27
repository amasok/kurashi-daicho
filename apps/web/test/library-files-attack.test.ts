// 書類の写真を壊しにいく。端末の読み失敗、完全に消すことの重なり、アカウントの切り替え、戻した世代。
// 製品は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import { documentsInUse, MAX_FILES, pictureOf } from '@torisetsu/domain/library';
import {
  isTooManyPixels,
  readImageHeader,
} from '../src/contexts/library/application/image-header.ts';
import type { NewDocument } from '../src/contexts/library/application/documents.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
} from './support/library.ts';
import { heic, jpeg, png, webp } from './support/photos.ts';

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;
let other: FakeDevice;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  other = new FakeDevice(server, ['hanako']);
});

const paper = (part: Partial<NewDocument> = {}): NewDocument => ({
  type: 'warranty',
  name: '保証書',
  pages: [jpeg()],
  ...part,
});

async function opened(at = device, account = hanako): Promise<Library> {
  const library = await at.open(account);
  if (library.state().entries.length === 0) {
    await library.edit().save(input());
    await flush(library);
  }
  return library;
}

const papers = (library: Library) => documentsInUse(only(library).product);
const add = async (library: Library, part: Partial<NewDocument> = {}) => {
  expect(await library.addDocument(only(library).id, paper(part))).toBeNull();
};
const firstDocument = (library: Library) => papers(library)[0]?.id ?? '';
const readFirst = (library: Library) => {
  const file = papers(library)[0]?.files[0];
  if (!file) throw new Error('書類がない');
  return library.openFile(only(library).id, file);
};

/** 1 台が写真を送り終えた後、サーバーからだけファイルがなくなり、次の編集で作り直すことになる */
async function lostOnServer(): Promise<Library> {
  const library = await opened();
  await add(library);
  await flush(library);
  server.files.clear();
  return library;
}

async function rename(library: Library, note: string): Promise<void> {
  const editor = library.edit(only(library).id);
  const { toInput } = await import('../src/contexts/library/application/product-input.ts');
  await editor.save({ ...toInput(editor.start), note });
}

describe('端末の読み失敗', () => {
  it('サーバーから消えたファイルは、端末の控えから作り直す', async () => {
    const library = await lostOnServer();
    await rename(library, 'メモ');
    await flush(library);
    expect(library.state().lost).toEqual([]);
    expect(await readFirst(await opened(other))).toEqual({ status: 'opened', bytes: jpeg() });
  });

  // 不具合: FileShelf.chunk が読み失敗を「ない」にするので、renewFiles が書類を外し、控えも消す
  it.fails('作り直すときに端末を 1 度読めなかっただけで、書類を外さない', async () => {
    const library = await lostOnServer();
    const read = device.store.chunk.bind(device.store);
    let failures = 1;
    device.store.chunk = (...args) =>
      failures-- > 0 ? Promise.reject(new Error('UnknownError')) : read(...args);
    await rename(library, 'メモ');
    await flush(library);
    await device.retry();
    await flush(library);
    expect(papers(library)).toHaveLength(1);
  });
});

describe('枚数の上限', () => {
  const photo: Partial<NewDocument> = {
    type: 'other',
    name: '製品の写真',
    thumbnail: jpeg(96, 96),
  };

  // 不具合: 替える前の写真も数えるので、40 枚ちょうどで写真を撮り直せない
  it.fails('40 枚あっても、製品の写真は撮り直せる', async () => {
    const library = await opened();
    await add(library, { pages: Array.from({ length: MAX_FILES - 1 }, () => jpeg()) });
    await add(library, photo);
    await flush(library);
    expect(await library.addDocument(only(library).id, paper(photo))).toBeNull();
  });

  it('40 枚を超える追加は、何も置かずに断る', async () => {
    const library = await opened();
    await add(library, { pages: Array.from({ length: MAX_FILES }, () => jpeg()) });
    await flush(library);
    expect(await library.addDocument(only(library).id, paper())).toBe('too-many-files');
    expect(device.store.files.size).toBe(MAX_FILES);
  });
});

describe('送っている途中で状況が変わる', () => {
  it('断片を送っている途中でアカウントが替わると、残りを送らず、相手には何も出ない', async () => {
    const taro = await newAccount('taro');
    device.remembered = ['hanako', 'taro'];
    const library = await opened();
    const held = server.hold('putChunk');
    await add(library, { pages: [jpeg(800, 600, 9_000_000)] });
    await held.reached;
    library.open(taro);
    held.release();
    await library.sync();
    await device.idle();
    expect(server.putChunks).toHaveLength(1);
    expect(library.state().entries).toEqual([]);
    library.open(hanako);
    await library.sync();
    await device.idle();
    await flush(library);
    expect(library.state()).toMatchObject({ unsent: 0, lost: [] });
    expect(server.putChunks).toHaveLength(3);
    expect(await readFirst(await opened(other))).toMatchObject({ status: 'opened' });
  });

  it('暗号化している間にログアウトしても、断片を残さない', async () => {
    const library = await opened();
    const keep = device.store.keepChunk.bind(device.store);
    let kept = 0;
    device.store.keepChunk = async (...args) => {
      // 1 つ目を置いた後で、ログアウトして控えを消す
      if (kept++ === 1) {
        library.close();
        await device.store.retain([]);
      }
      return keep(...args);
    };
    const id = only(library).id;
    const result = await library.addDocument(id, paper({ pages: [jpeg(), jpeg(), jpeg()] }));
    expect(result).not.toBeNull();
    expect(device.store.files.size).toBe(0);
    expect(device.store.pending()).toEqual([]);
  });

  it('暗号化している間に製品が消されたら、足さず、置いた断片も残さない', async () => {
    const library = await opened();
    const keep = device.store.keepChunk.bind(device.store);
    let kept = 0;
    device.store.keepChunk = async (...args) => {
      if (kept++ === 0) expect(await library.remove(only(library))).toBeNull();
      return keep(...args);
    };
    expect(await library.addDocument(only(library).id, paper())).toBe('changed');
    expect(device.store.files.size).toBe(0);
  });

  it('写真を送っている途中で製品を消しても、戻せば写真が開ける', async () => {
    const library = await opened();
    const held = server.hold('putChunk');
    await add(library);
    await held.reached;
    expect(await library.remove(only(library))).toBeNull();
    held.release();
    await flush(library);
    await flush(library);
    expect(library.state().unsent).toBe(0);
    expect(await library.restore(only(library))).toBeNull();
    await flush(library);
    const second = await opened(other);
    for (const found of papers(second)) {
      for (const file of found.files) {
        expect(await second.openFile(only(second).id, file)).toMatchObject({ status: 'opened' });
      }
    }
    expect(library.state().lost).toEqual([]);
  });

  it('完全に消す途中で応答を失っても、もう一度で消し終わる', async () => {
    const library = await opened();
    await add(library, { pages: [jpeg(), jpeg()] });
    await flush(library);
    const id = only(library).id;
    const documentId = firstDocument(library);
    await library.removeDocument(id, documentId);
    await flush(library);
    server.lose('removeFile');
    expect(await library.purgeDocument(id, documentId)).toBe('unreachable');
    expect(await library.purgeDocument(id, documentId)).toBeNull();
    await flush(library);
    expect(server.files.size).toBe(0);
    expect(device.store.files.size).toBe(0);
    expect(only(library).product.documents).toEqual([]);
  });

  it('1 台が完全に消した書類を、もう 1 台がオフラインで戻すと、端末の控えから送り直す', async () => {
    const library = await opened();
    await add(library);
    await flush(library);
    const id = only(library).id;
    const documentId = firstDocument(library);
    await library.removeDocument(id, documentId);
    await flush(library);
    const second = await opened(other);
    // 消した書類の控えは、戻す端末にはない。見たことのある端末にだけある
    server.offline = true;
    expect(await library.restoreDocument(id, documentId)).toBeNull();
    await device.idle();
    expect(library.state().unsent).toBe(1);
    server.offline = false;
    expect(await second.purgeDocument(id, documentId)).toBeNull();
    await flush(second);
    await device.retry();
    await flush(library);
    await flush(library);
    expect(library.state().unsent).toBe(0);
    expect(papers(library)).toHaveLength(1);
    expect(library.state().lost).toEqual([]);
    await second.sync({ fresh: true });
    expect(await readFirst(second)).toMatchObject({ status: 'opened' });
  });

  it('戻した世代に書類がなくても、選んで残せば写真を作り直す', async () => {
    const library = await opened();
    const before = new Map(server.products);
    await add(library);
    await flush(library);
    server.rollBack(before);
    server.files.clear();
    await flush(library);
    const { id, waiting } = only(library);
    if (waiting?.step === 'choose') {
      const choices = Object.fromEntries(
        waiting.conflicts.map(({ key }) => [key, 'mine' as const]),
      );
      expect(await library.choose(id, waiting.seen, choices)).toBeNull();
      await flush(library);
    }
    expect(library.state().unsent).toBe(0);
    expect(papers(library)).toHaveLength(1);
    expect(await readFirst(await opened(other))).toMatchObject({ status: 'opened' });
  });

  it('2 台が製品の写真を替えると、選ばなかったほうも書類に残り、開ける', async () => {
    const mine = await opened();
    const theirs = await opened(other);
    const photo = (size: number): Partial<NewDocument> => ({
      type: 'other',
      name: '製品の写真',
      pages: [jpeg(800, 600, size)],
      thumbnail: jpeg(96, 96, size),
    });
    server.offline = true;
    await add(mine, photo(100));
    await device.idle();
    server.offline = false;
    await add(theirs, photo(200));
    await flush(theirs);
    await device.retry();
    await flush(mine);
    const { id, waiting } = only(mine);
    if (waiting?.step !== 'choose') throw new Error('選ぶのを待っていない');
    expect(waiting.conflicts.map(({ item }) => item)).toEqual(['picture']);
    expect(await mine.choose(id, waiting.seen, { picture: 'theirs' })).toBeNull();
    await flush(mine);
    expect(mine.state().unsent).toBe(0);
    expect(papers(mine)).toHaveLength(2);
    expect(pictureOf(only(mine).product)?.thumbnail).toBeDefined();
    const again = await opened(new FakeDevice(server, ['hanako']));
    for (const found of papers(again)) {
      const [file] = found.files;
      if (!file) throw new Error('ファイルがない');
      expect(await again.openFile(id, file)).toMatchObject({ status: 'opened' });
    }
  });
});

describe('別のファイルの断片', () => {
  it('同じ大きさの別のファイルの断片に差し替えても、開かない', async () => {
    const library = await opened();
    await add(library, { pages: [jpeg(800, 600, 300), jpeg(600, 800, 300)] });
    await flush(library);
    const [first, second] = [...server.files.values()];
    if (!first || !second) throw new Error('ファイルがない');
    const swapped = first.chunks.get(0);
    first.chunks.set(0, second.chunks.get(0) ?? new Uint8Array());
    second.chunks.set(0, swapped ?? new Uint8Array());
    const reader = await opened(other);
    for (const file of papers(reader)[0]?.files ?? []) {
      expect(await reader.openFile(only(reader).id, file)).toMatchObject({ status: 'failed' });
    }
    expect(other.store.files.size).toBe(0);
  });
});

describe('先頭のバイトを崩した写真', () => {
  const samples = [
    jpeg(4000, 3000, 200),
    png(4000, 3000),
    webp.extended(4000, 3000),
    webp.lossless(4000, 3000),
    webp.lossy(4000, 3000),
    heic(4000, 3000),
  ];

  it('どこを書き換えても、例外にならず、すぐに答える', { timeout: 60_000 }, () => {
    let state = 1;
    const next = (limit: number) => {
      state = (state * 48_271) % 2_147_483_647;
      return state % limit;
    };
    for (let round = 0; round < 30_000; round += 1) {
      const bytes = (samples[round % samples.length] ?? samples[0])?.slice();
      if (!bytes) throw new Error('見本がない');
      for (let count = next(6) + 1; count > 0; count -= 1) {
        bytes[next(bytes.length)] = [0, 1, 0xff, next(256)][next(4)] ?? 0;
      }
      const header = readImageHeader(bytes.slice(0, next(bytes.length) + 1));
      if (header) expect(typeof isTooManyPixels(header)).toBe('boolean');
    }
  });

  it.each([
    ['0xFF だけ', [0xff, 0xd8], 0xff],
    ['長さ 0 の区切り', [0xff, 0xd8, 0xff, 0xe0, 0, 0], 0xff],
    ['長さを持たない印だけ', [0xff, 0xd8], 0x01],
  ])('4 MiB の %s でも、固まらずに断る', (_, head, fill) => {
    const bytes = new Uint8Array(4 * 1024 * 1024).fill(fill);
    bytes.set(head);
    expect(readImageHeader(bytes)).toBeNull();
  });
});
