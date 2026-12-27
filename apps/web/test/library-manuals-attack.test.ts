// PDF の書類、「端末に置く」、書き出しを、壊しにいく側のテスト。製品は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import type { Bytes } from '@torisetsu/crypto';
import type { Product, ProductFile } from '@torisetsu/domain/library';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { checkPdf } from '../src/contexts/library/application/pdf.ts';
import { isOnDevice } from '../src/contexts/library/application/placing.ts';
import { LibraryError } from '../src/contexts/library/application/ports.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  personalOnly,
} from './support/library.ts';
import { unzip } from './support/zip.ts';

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

const signal = new AbortController().signal;
function pdf(length = 5000): Bytes {
  const bytes = Uint8Array.from({ length }, (_, index) => (index * 7) & 0xff);
  bytes.set(new TextEncoder().encode('%PDF-1.7\n'));
  return bytes;
}

const entryOf = (library: Library, name: string) => {
  const entry = library.state().entries.find(({ product }) => product.name === name);
  if (!entry) throw new Error(`${name} がない`);
  return entry;
};
const filesOf = (library: Library, name: string) =>
  entryOf(library, name).product.documents.flatMap(({ files }) => files);
const held = (library: Library, name: string) =>
  filesOf(library, name).map((file) => isOnDevice(library.state().device, file));

async function addPdf(library: Library, name: string, title = '説明書', bytes = pdf()) {
  const document = { type: 'manual' as const, name: title, pages: [], pdf: { bytes, pages: 1 } };
  expect(await library.addDocument(entryOf(library, name).id, document)).toBeNull();
  await flush(library);
}

/** 1 台目で、製品ごとに PDF を 1 つ足して送り終える */
async function prepare(...names: readonly [string, number?][]): Promise<Library> {
  const library = await device.open(hanako);
  for (const [name, length] of names) {
    await library.edit().save(input({ name }));
    await flush(library);
    await addPdf(library, name, '説明書', pdf(length));
  }
  return library;
}

/** chunk を取りに行ったところで止める */
function holdChunk() {
  const arrived = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  server.before = (method) => {
    if (method !== 'chunk') return;
    server.before = null;
    arrived.resolve(undefined);
    return release.promise;
  };
  return {
    arrived: arrived.promise,
    release: () => {
      release.resolve(undefined);
    },
  };
}

const placedIds = () => [...other.store.placed.keys()].map((key) => key.split(' ')[2]);

describe('端末に置く: 取りに行っている途中', () => {
  it('ほかの製品を選ぶのをやめたら、選び直したことにしない', async () => {
    const first = await prepare(['炊飯器'], ['掃除機']);
    const second = await other.open(hanako);
    for (const name of ['炊飯器', '掃除機']) {
      expect(await second.placeOnDevice(entryOf(second, name).id, true)).toBeNull();
      await other.idle();
    }
    // 両方に書類が増えた
    await addPdf(first, '炊飯器', '別冊', pdf(300));
    await addPdf(first, '掃除機', '別冊', pdf(400));
    const gate = holdChunk();
    await second.sync();
    await gate.arrived;
    // 並びで後ろの製品 (まだ取りに行っていない方) を、選ぶのをやめる
    const waiting = entryOf(second, '掃除機').id;
    expect(await second.placeOnDevice(waiting, false)).toBeNull();
    gate.release();
    await other.idle();
    expect(placedIds()).not.toContain(waiting);
    expect(second.state().device.placed.has(waiting)).toBe(false);
  });

  it('選ぶのをやめた製品は、続きを取りに行かない', async () => {
    const first = await prepare(['炊飯器']);
    await addPdf(first, '炊飯器', '別冊', pdf(300));
    const second = await other.open(hanako);
    const gate = holdChunk();
    await second.placeOnDevice(entryOf(second, '炊飯器').id, true);
    await gate.arrived;
    await second.placeOnDevice(entryOf(second, '炊飯器').id, false);
    gate.release();
    await other.idle();
    expect(server.gotChunks).toHaveLength(1);
    expect(placedIds()).toEqual([]);
  });

  it('ログアウトしたら、届いたものを端末に残さず、続きも取りに行かない', async () => {
    const first = await prepare(['炊飯器']);
    await addPdf(first, '炊飯器', '別冊', pdf(300));
    const second = await other.open(hanako);
    const gate = holdChunk();
    await second.placeOnDevice(entryOf(second, '炊飯器').id, true);
    await gate.arrived;
    other.remembered = [];
    second.close();
    await second.tidy();
    gate.release();
    await other.idle();
    expect(other.store.files.size).toBe(0);
    expect(other.store.placed.size).toBe(0);
    expect(server.gotChunks).toHaveLength(1);
  });

  it('失敗が続いても、つながり直すたびに 1 ファイル 3 回までしか取りに行かない', async () => {
    await prepare(['炊飯器']);
    const second = await other.open(hanako);
    let tries = 0;
    server.before = (method) => {
      if (method !== 'chunk') return;
      tries += 1;
      throw new LibraryError('trouble');
    };
    await second.placeOnDevice(entryOf(second, '炊飯器').id, true);
    await other.idle();
    for (let count = 0; count < 10; count += 1) {
      server.time += 60 * 60_000;
      await second.sync({ resend: true });
      await other.idle();
    }
    expect(tries).toBe(3);
  });
});

describe('端末に置く: 空きが足りないとき', () => {
  it('空きができた後に選び直すと、端末に置ける', async () => {
    await prepare(['炊飯器']);
    const second = await other.open(hanako);
    const { id } = entryOf(second, '炊飯器');
    const keepChunk = other.store.keepChunk.bind(other.store);
    other.store.keepChunk = () => Promise.reject(new Error('full'));
    await second.placeOnDevice(id, true);
    await other.idle();
    expect(second.state().placeProblem).toBe('not-kept');

    other.store.keepChunk = keepChunk;
    await second.placeOnDevice(id, false);
    await second.placeOnDevice(id, true);
    await other.idle();
    expect(held(second, '炊飯器')).toEqual([true]);
    expect(second.state().placeProblem).toBeNull();
  });

  it('入らない製品を選ぶのをやめたら、ほかの選んだ製品を取りに行く', async () => {
    await prepare(['炊飯器', 20_000], ['掃除機', 100]);
    const second = await other.open(hanako);
    other.store.makeRoom = (bytes) => Promise.resolve(bytes < 1000);
    const big = entryOf(second, '炊飯器').id;
    await second.placeOnDevice(big, true);
    await other.idle();
    await second.placeOnDevice(entryOf(second, '掃除機').id, true);
    await other.idle();
    await second.placeOnDevice(big, false);
    await other.idle();
    expect(held(second, '掃除機')).toEqual([true]);
  });
});

const product = (part: Partial<Product> = {}, files = 1): Product => ({
  format: 1,
  name: '炊飯器',
  warranties: [],
  documents: [
    {
      id: crypto.randomUUID(),
      type: 'manual',
      name: '説明書',
      files: Array.from({ length: files }, () => ({
        id: crypto.randomUUID(),
        key: 'secret',
        type: 'pdf' as const,
        size: 60,
        pages: 1,
      })),
    },
  ],
  editedAt: 1,
  ...part,
});
const read = (_id: string, { size }: ProductFile) => Promise.resolve(pdf(size));

describe('書き出し', () => {
  it('製品の名前が、いちばん上のファイルの名前と同じでも、フォルダとファイルがぶつからない', async () => {
    const names = ['export.json', 'products.json', 'PRODUCTS.CSV', '入らなかったもの.txt'];
    const items = names.map((name) => ({ id: name, product: product({ name }) }));
    const { files } = await exportedBy(exportProducts(personalOnly(items), Date.now(), read));
    const paths = [...files.keys()].map((path) => path.normalize('NFKC').toLowerCase());
    for (const path of paths) {
      const parts = path.split('/');
      for (let end = 1; end < parts.length; end += 1) {
        expect(paths).not.toContain(parts.slice(0, end).join('/'));
      }
    }
  });

  it('入らないファイルがある製品は、消してよいと数えない。途中でやめても作り直せる', async () => {
    const whole = product({}, 2);
    const partly = product({}, 2);
    const items = [
      { id: 'a', product: whole, revisions: ['ra'] },
      { id: 'b', product: partly, revisions: ['rb'] },
      { id: 'c', product: null, revisions: ['rc'] },
    ];
    const [missing, later] = partly.documents[0]?.files.map(({ id }) => id) ?? [];
    const controller = new AbortController();
    let aborting = true;
    const exporting = exportProducts(personalOnly(items), Date.now(), (id, file) => {
      // 入らないファイルを数えた後で、やめる
      if (file.id === later && aborting) controller.abort();
      return file.id === missing ? Promise.resolve(null) : read(id, file);
    });
    await expect(exporting.next(controller.signal)).rejects.toThrow();
    aborting = false;
    const { files, lost, revisions, count } = await exportedBy(exporting);
    expect({ lost, count, revisions }).toEqual({ lost: 1, count: 2, revisions: ['ra'] });
    expect(result(files)).toHaveLength(3);
  });

  const result = (files: Map<string, Bytes>) =>
    [...files.keys()].filter((path) => path.endsWith('.pdf'));

  it('分ける大きさの境目: ちょうどなら 1 つ、1 バイト超えると 2 つ', async () => {
    const items = [{ id: 'a', product: product({}, 2) }];
    expect(
      (await exportedBy(exportProducts(personalOnly(items), 0, read, 120))).parts,
    ).toHaveLength(1);
    const split = await exportedBy(exportProducts(personalOnly(items), 0, read, 119));
    expect(split.parts).toHaveLength(2);
    expect(result(split.files)).toHaveLength(2);
  });

  it('長い名前は、絵文字の途中で切らず、255 バイトに収まる', async () => {
    const name = `a${'🍚'.repeat(99)}`.slice(0, 99);
    const items = [{ id: 'a', product: product({ name }, 40) }];
    const part = await exportProducts(personalOnly(items), 0, read).next(signal);
    for (const path of unzip(new Uint8Array(await part.blob.arrayBuffer())).keys()) {
      for (const piece of path.split('/')) {
        // 半分に切れた文字は、ZIP の名前では置き換えの文字になる
        expect(piece).not.toContain('\uFFFD');
        expect(new TextEncoder().encode(piece).length).toBeLessThanOrEqual(255);
      }
    }
  });
});

it('PDF を確かめる途中でやめたら、部屋に渡さない', async () => {
  const controller = new AbortController();
  let asked = 0;
  const checking = checkPdf(
    { countPages: () => Promise.resolve((asked += 1)) },
    new Blob([pdf()]),
    controller.signal,
  );
  controller.abort();
  await expect(checking).rejects.toThrow();
  expect(asked).toBe(0);
});
