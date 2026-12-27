// 公式サイトの画像を取ってくる間に、人の操作が重なる場合 (docs/stage-4.md の「公式サイトの画像」)。どれも架空のもの
import {
  addDocument,
  addedByAgent,
  filesInUse,
  MAX_FILES,
  pictureOf,
  type Product,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhotoPort } from '../src/contexts/library/application/photo.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { LibraryAccount } from '../src/contexts/library/index.ts';
import { FakeDevice, FakeLibraryServer, flush, newAccount, only } from './support/library.ts';
import { jpeg, png } from './support/photos.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const DOCUMENT = '00000000-0000-4000-8000-0000000000d1';
const MANUAL = '00000000-0000-4000-8000-0000000000d2';
const SITE = 'https://www.example.com/products/kt-1/';
const OTHER = 'https://www.example.org/';
const IMAGE = 'https://www.example.com/a.png';
const AT = 1_799_000_000_000;
const KETTLE: Product = addedByAgent(
  {
    format: 1,
    name: '架空のケトル',
    warranties: [],
    documents: [],
    siteUrl: SITE,
    sitePicture: { status: 'found', url: SITE, documentId: DOCUMENT },
    editedAt: AT,
  },
  '架空のお手伝いさん',
  AT,
);
const SMALL = jpeg(128, 96);
const OWN = { type: 'other' as const, name: '製品の写真', pages: [jpeg()], thumbnail: SMALL };

const photos = { render: vi.fn<PhotoPort['render']>(), thumbnail: vi.fn<PhotoPort['thumbnail']>() };
let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;
let other: FakeDevice;

beforeEach(async () => {
  photos.render.mockReset().mockResolvedValue(jpeg(800, 600));
  photos.thumbnail.mockReset().mockResolvedValue(SMALL);
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  [device, other] = [0, 1].map(() => {
    const made = new FakeDevice(server, ['hanako']);
    made.photos = photos;
    return made;
  }) as [FakeDevice, FakeDevice];
  await write(1, KETTLE);
  server.sites.set(SITE, () => [IMAGE]);
  server.sites.set(OTHER, () => [IMAGE]);
  server.sources.set(IMAGE, () => png(10, 10));
});

const write = (version: number, product: Product) =>
  server.write(hanako, ID, version, JSON.stringify(product));

/** 画像を取りに行っている途中で止める */
async function midway(method: 'siteImages' | 'siteImage' = 'siteImage') {
  const held = server.hold(method);
  const library = device.tab();
  library.open(hanako);
  await library.sync();
  await held.reached;
  return { library, held };
}

describe('直している画面を開いたまま、自動の取得が終わる', () => {
  it('ほかの項目を直して保存しても、聞かずに、写真もメモも残る', async () => {
    const { library, held } = await midway();
    const editor = library.edit(ID);
    held.release();
    await device.idle();
    expect(pictureOf(only(library).product)?.documentId).toBe(DOCUMENT);
    const saved = await editor.save({ ...toInput(editor.start), note: '架空のメモ' });
    expect(saved.status).toBe('saved');
    await flush(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product.note).toBe('架空のメモ');
    expect(pictureOf(product)?.documentId).toBe(DOCUMENT);
    expect(product).not.toHaveProperty('sitePicture');
  });

  it('公式サイトを替えて保存したら、前のサイトの写真は、聞かずに捨てる', async () => {
    const { library, held } = await midway();
    const editor = library.edit(ID);
    held.release();
    await device.idle();
    const saved = await editor.save({ ...toInput(editor.start), siteUrl: OTHER });
    expect(saved.status).toBe('saved');
    await flush(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product.siteUrl).toBe(OTHER);
    expect(pictureOf(product)).toBeUndefined();
    expect(product).not.toHaveProperty('sitePicture');
  });

  it('取りに行っている間に公式サイトを替えたら、届いた写真は付けない', async () => {
    const { library, held } = await midway();
    const editor = library.edit(ID);
    await editor.save({ ...toInput(editor.start), siteUrl: OTHER });
    held.release();
    await device.idle();
    await flush(library);
    const { product } = only(library);
    expect(product.documents).toEqual([]);
    expect(product.siteUrl).toBe(OTHER);
  });
});

describe('送信待ちと重なる', () => {
  const byPerson = addDocument(KETTLE, { ...OWN, id: MANUAL, files: [] }, AT + 1, 'dGFrZW4');

  it('取ってきた写真を送れないうちに、ほかの端末で人が写真を付けたら、聞かずに人の写真を残す', async () => {
    const { library, held } = await midway();
    server.before = (method) => {
      if (method === 'put') server.fail('put');
    };
    held.release();
    await device.idle();
    expect(only(library).waiting).not.toBeNull();
    server.before = null;
    await write(2, byPerson);
    await flush(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product.documents.map(({ id }) => id)).toEqual([MANUAL]);
    expect(product.picture).toEqual(byPerson.picture);
  });

  it('つながっていない端末で付けた人の写真は、別の端末が先に取ってきても残る', async () => {
    const offline = other.tab();
    server.sites.set(SITE, () => {
      throw new Error('まだ取らない');
    });
    offline.open(hanako);
    await offline.sync();
    await other.idle();
    server.offline = true;
    expect(await offline.addDocument(ID, OWN)).toBeNull();
    await other.idle();

    server.offline = false;
    server.sites.set(SITE, () => [IMAGE]);
    const fast = await device.open(hanako);
    expect(pictureOf(only(fast).product)?.documentId).toBe(DOCUMENT);

    await flush(offline);
    await flush(fast);
    for (const library of [offline, fast]) {
      const { product, waiting } = only(library);
      expect(waiting).toBeNull();
      expect(product.documents).toHaveLength(1);
      expect(product.documents[0]).not.toHaveProperty('sourceUrl');
      expect(pictureOf(product)?.documentId).toBe(product.documents[0]?.id);
    }
  });
});

describe('途中でやめる、上限の近く', () => {
  it.each(['siteImages', 'siteImage'] as const)(
    '%s の途中で閉じたら、失敗にせず、次に開いたときに取ってくる',
    async (method) => {
      const { library, held } = await midway(method);
      library.close();
      held.release();
      await device.idle();
      expect(server.products.get(ID)?.version).toBe(1);
      expect(server.files.size).toBe(0);
      expect(pictureOf(only(await device.open(hanako)).product)?.documentId).toBe(DOCUMENT);
    },
  );

  /** ページを `count` 枚持つ説明書 */
  function withFiles(count: number): Product {
    const files = Array.from({ length: count }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`,
      type: 'jpeg' as const,
      key: 'A'.repeat(43),
      size: 1,
      pages: 1,
    }));
    server.attach(ID, ...files.map(({ id }) => id));
    return { ...KETTLE, documents: [{ id: MANUAL, type: 'manual', name: '説明書', files }] };
  }

  it('ファイルが 39 個なら、40 個目として写真を足す', async () => {
    await write(2, withFiles(MAX_FILES - 1));
    const { product } = only(await device.open(hanako));
    expect(filesInUse(product as Product)).toHaveLength(MAX_FILES);
    expect(pictureOf(product)?.documentId).toBe(DOCUMENT);
  });

  it('ファイルが 40 個なら、外へ取りに行かず、失敗にもせず、何も知らせない', async () => {
    await write(2, withFiles(MAX_FILES));
    const library = await device.open(hanako);
    expect(server.fetched).toEqual([]);
    expect(only(library).product.sitePicture?.status).toBe('found');
    expect(library.state().manualProblem).toBeNull();
    expect(device.timers.size).toBe(0);
  });
});
