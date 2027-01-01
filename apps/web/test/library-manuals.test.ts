// PDF を足す・開く、「端末に置く」、書き出し。製品は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import type { Bytes } from '@torisetsu/crypto';
import { MAX_FILE_BYTES, type Product, type ProductFile } from '@torisetsu/domain/library';
import {
  distinctNames,
  exportProducts,
  safeName,
} from '../src/contexts/library/application/export.ts';
import { checkPdf, isPdf, PdfRefused } from '../src/contexts/library/application/pdf.ts';
import { isOnDevice } from '../src/contexts/library/application/placing.ts';
import { LibraryError } from '../src/contexts/library/application/ports.ts';
import { crc32 } from '../src/contexts/library/application/zip.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
  sealJson,
  text,
  personalOnly,
} from './support/library.ts';
import { jpeg } from './support/photos.ts';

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
const bytesOf = (content: string): Bytes => new TextEncoder().encode(content);
function pdf(length = 5000): Bytes {
  const bytes = Uint8Array.from({ length }, (_, index) => (index * 7) & 0xff);
  bytes.set(bytesOf('%PDF-1.7\n'));
  return bytes;
}

async function opened(at = device): Promise<Library> {
  const library = await at.open(hanako);
  if (library.state().entries.length === 0) {
    await library.edit().save(input());
    await flush(library);
  }
  return library;
}

async function addPdf(library: Library, bytes = pdf(), name = '説明書'): Promise<void> {
  const document = { type: 'manual' as const, name, pages: [], pdf: { bytes, pages: 48 } };
  expect(await library.addDocument(only(library).id, document)).toBeNull();
}

const filesOf = (library: Library): ProductFile[] =>
  only(library).product.documents.flatMap(({ files }) => files);
const firstFile = (library: Library): ProductFile => {
  const [file] = filesOf(library);
  if (!file) throw new Error('書類がない');
  return file;
};

describe('PDF を足す', () => {
  it('選んだ PDF を、そのままの中身で、もう 1 台で開ける', async () => {
    const library = await opened();
    const checked = await library.readPdf(new Blob([pdf()]), signal);
    expect(checked).toEqual({ bytes: pdf(), pages: 3 });
    await addPdf(library);
    await flush(library);
    const second = await opened(other);
    const file = firstFile(second);
    expect(file).toMatchObject({ type: 'pdf', size: 5000, pages: 48 });
    expect(await second.openFile(only(second).id, file)).toEqual({
      status: 'opened',
      bytes: pdf(),
    });
  });

  it('先頭のバイトが違うものと、大きすぎるものは、部屋に渡す前に断る', async () => {
    const seen: number[] = [];
    const port = {
      countPages: ({ length }: Bytes) => {
        seen.push(length);
        return Promise.resolve(1);
      },
    };
    const refused = async (source: Blob) =>
      checkPdf(port, source, signal).catch((error: unknown) =>
        error instanceof PdfRefused ? error.problem : error,
      );
    for (const content of ['<!doctype html>', '<svg/>', ' %PDF-1.7', '%PDF', '']) {
      const source = new File([content], 'a.pdf', { type: 'application/pdf' });
      expect(await refused(source)).toBe('not-pdf');
    }
    expect(await refused({ size: MAX_FILE_BYTES + 1 } as Blob)).toBe('too-large');
    expect(seen).toEqual([]);
    expect(await refused(new Blob([pdf(MAX_FILE_BYTES)]))).toMatchObject({ pages: 1 });
    expect(isPdf(pdf())).toBe(true);
  });

  it('形を偽った中身は、足すときも、開くときも断る', async () => {
    const library = await opened();
    const { id } = only(library);
    const html = bytesOf('<!doctype html><script>alert(1)</script>');
    for (const bytes of [html, jpeg(), bytesOf('<svg onload="alert(1)"/>')]) {
      const document = { type: 'manual' as const, name: '説明書', pages: [] };
      expect(await library.addDocument(id, { ...document, pdf: { bytes, pages: 1 } })).toBe(
        'invalid',
      );
    }
    const large = { bytes: pdf(MAX_FILE_BYTES + 1), pages: 1 };
    const document = { type: 'manual' as const, name: '説明書', pages: [], pdf: large };
    expect(await library.addDocument(id, document)).toBe('invalid');
    expect(device.store.files.size).toBe(0);

    // 細工した端末が、写真を PDF と偽った記録を書いた
    await addPdf(library);
    await flush(library);
    const { product, version } = only(library);
    const lying = {
      ...product,
      documents: product.documents.map((found) => ({
        ...found,
        files: found.files.map((file) => ({ ...file, type: 'jpeg' })),
      })),
    };
    await server.write(hanako, id, version + 1, JSON.stringify(lying));
    const second = await opened(other);
    expect(await second.openFile(id, firstFile(second))).toEqual({
      status: 'failed',
      problem: 'broken-file',
    });
  });
});

describe('端末に置く', () => {
  const held = (library: Library) =>
    filesOf(library).map((file) => isOnDevice(library.state().device, file));

  /** 1 台目で足し終えて、2 台目で選ぶ */
  async function placed(bytes = pdf()): Promise<Library> {
    const library = await opened();
    await addPdf(library, bytes);
    await flush(library);
    const second = await opened(other);
    expect(held(second)).toEqual([false]);
    expect(await second.placeOnDevice(only(second).id, true)).toBeNull();
    await other.idle();
    return second;
  }

  it('選ぶと取りに行き、電波がなくても開ける。後から足された書類も取る', async () => {
    const second = await placed();
    expect(second.state().device.placed.has(only(second).id)).toBe(true);
    expect(held(second)).toEqual([true]);
    expect(server.gotChunks).toHaveLength(1);

    const first = await opened();
    await addPdf(first, pdf(300), '別冊');
    await flush(first);
    await second.sync();
    await other.idle();
    expect(held(second)).toEqual([true, true]);
    expect(server.gotChunks).toHaveLength(2);
    // そろっていれば、もう取りに行かない
    await second.sync();
    await other.idle();
    expect(server.gotChunks).toHaveLength(2);

    server.offline = true;
    const again = await other.open(hanako);
    for (const file of filesOf(again)) {
      expect(await again.openFile(only(again).id, file)).toMatchObject({ status: 'opened' });
    }
  });

  it('置いた分は片付けで消えず、やめると、ほかの控えと同じに扱う', async () => {
    const second = await placed();
    await other.store.trimFiles(0);
    expect(other.store.files.size).toBe(1);
    expect(await second.placeOnDevice(only(second).id, false)).toBeNull();
    expect(second.state().device.placed.size).toBe(0);
    expect(other.store.files.size).toBe(1);
    await other.store.trimFiles(0);
    expect(other.store.files.size).toBe(0);
  });

  it('電波がないときに選ぶと、つながったときに取りに行く', async () => {
    const library = await opened();
    await addPdf(library);
    await flush(library);
    const second = await opened(other);
    server.offline = true;
    expect(await second.placeOnDevice(only(second).id, true)).toBeNull();
    await other.idle();
    expect(second.state().placeProblem).toBe('unreachable');
    server.offline = false;
    await second.sync({ resend: true });
    await other.idle();
    expect(held(second)).toEqual([true]);
    expect(second.state().placeProblem).toBeNull();
  });

  it('空きがなければ伝え、何度も取りに行かない', async () => {
    other.store.room = 100;
    const second = await placed();
    expect(second.state().placeProblem).toBe('not-kept');
    expect(server.gotChunks).toEqual([]);
    // 空きがあると答えたのに、書けない
    other.store.room = Infinity;
    const keepChunk = other.store.keepChunk.bind(other.store);
    other.store.keepChunk = () => Promise.reject(new Error('full'));
    await second.placeOnDevice(only(second).id, true);
    await other.idle();
    expect(second.state().placeProblem).toBe('not-kept');
    expect(server.gotChunks).toHaveLength(1);
    await second.sync();
    await other.idle();
    expect(server.gotChunks).toHaveLength(1);
    other.store.keepChunk = keepChunk;
  });

  it('1 日の上限に達したら 1 時間空け、受け取るたびには試さない', async () => {
    let tries = 0;
    server.before = (method) => {
      if (method !== 'chunk') return;
      tries += 1;
      throw new LibraryError('file-daily-limit');
    };
    const second = await placed();
    for (let count = 0; count < 5; count += 1) {
      await second.sync();
      await other.idle();
    }
    expect(tries).toBe(1);
    expect([...other.timers.values()].map(({ delay }) => delay)).toEqual([60 * 60_000]);
    server.before = null;
    server.time += 60 * 60_000;
    await other.retry();
    expect(held(second)).toEqual([true]);
  });

  it('開けないファイルを、受け取るたびに取り直さない', async () => {
    const library = await opened();
    await addPdf(library);
    await flush(library);
    for (const { chunks } of server.files.values()) {
      const chunk = chunks.get(0);
      if (chunk) chunk[20] = (chunk[20] ?? 0) ^ 1;
    }
    const second = await opened(other);
    await second.placeOnDevice(only(second).id, true);
    await other.idle();
    for (let count = 0; count < 5; count += 1) {
      server.time += 60 * 60_000;
      await second.sync({ resend: true });
      await other.idle();
    }
    expect(server.gotChunks).toHaveLength(1);
    expect(second.state().placeProblem).toBe('given-up');
    // 後から足された書類は、取りに行く
    await addPdf(library, pdf(300), '別冊');
    await flush(library);
    await second.sync();
    await other.idle();
    expect(held(second)).toEqual([false, true]);
  });

  it('消した製品の分は守らず、戻すとまた置く。ログアウトすると、選んだことも消える', async () => {
    const second = await placed();
    const { id } = only(second);
    expect(await second.remove(only(second))).toBeNull();
    await flush(second);
    await other.idle();
    expect([...other.store.placed.values()]).toEqual([[]]);
    expect(await second.restore(only(second))).toBeNull();
    await flush(second);
    await other.idle();
    expect([...other.store.placed.values()]).toEqual([[firstFile(second).id]]);
    expect(second.state().device.placed.has(id)).toBe(true);
    other.remembered = [];
    second.close();
    await second.tidy();
    expect(other.store.placed.size).toBe(0);
    expect(other.store.files.size).toBe(0);
  });

  it('覚えない端末では選べない', async () => {
    const library = await opened();
    await addPdf(library);
    await flush(library);
    const borrowed = new FakeDevice(server, []);
    const tab = borrowed.tab();
    tab.open({ ...hanako, remembered: false });
    await tab.sync();
    expect(await tab.placeOnDevice(only(tab).id, true)).toBe('trouble');
    expect(borrowed.store.placed.size).toBe(0);
  });
});

describe('書き出し', () => {
  it('中身が、登録したものと同じ。鍵と消したものは入らない', async () => {
    const library = await opened();
    await addPdf(library);
    const receipt = { type: 'receipt' as const, name: 'レシート', pages: [jpeg(), jpeg(640, 480)] };
    expect(await library.addDocument(only(library).id, receipt)).toBeNull();
    await addPdf(library, pdf(100), '消す書類');
    await flush(library);
    const unwanted = only(library).product.documents.at(-1)?.id ?? '';
    expect(await library.removeDocument(only(library).id, unwanted)).toBeNull();
    await flush(library);
    const { product } = only(library);

    const second = await opened(other);
    const { files, json, ...result } = await exportedBy(second.exportAll());
    expect(result).toMatchObject({ count: 1, missing: 0, lost: 0 });
    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]).toMatch(/^くらし台帳-\d{4}-\d{2}-\d{2}\.zip$/);
    expect([...files.keys()]).toEqual([
      'export.json',
      '自分/products.json',
      '自分/products.csv',
      '自分/ほしぞら炊飯器/説明書.pdf',
      '自分/ほしぞら炊飯器/レシート-1.jpg',
      '自分/ほしぞら炊飯器/レシート-2.jpg',
    ]);
    expect(files.get('自分/ほしぞら炊飯器/説明書.pdf')).toEqual(pdf());
    expect(files.get('自分/ほしぞら炊飯器/レシート-2.jpg')).toEqual(jpeg(640, 480));
    for (const { key } of filesOf(library)) expect(json).not.toContain(key);
    const [written] = (JSON.parse(json) as { products: Product[] }).products;
    expect(written).toMatchObject({ name: product.name, editedAt: product.editedAt });
    expect(written?.documents).toHaveLength(2);
    expect(written?.documents[0]?.files[0]).toMatchObject({
      path: '自分/ほしぞら炊飯器/説明書.pdf',
    });
  });

  it('つながっていなければ、端末にあるものだけを入れ、入らなかったものを一覧にする', async () => {
    const library = await opened();
    await addPdf(library);
    await addPdf(library, pdf(200), '別冊');
    await flush(library);
    const second = await opened(other);
    await second.openFile(only(second).id, firstFile(second));
    server.offline = true;
    const { files, lost } = await exportedBy(second.exportAll());
    expect(lost).toBe(1);
    expect(files.get('自分/ほしぞら炊飯器/説明書.pdf')).toEqual(pdf());
    expect(files.has('自分/ほしぞら炊飯器/別冊.pdf')).toBe(false);
    expect(text(files.get('入らなかったもの.txt'))).toContain('自分/ほしぞら炊飯器/別冊.pdf');
  });

  it('途中で電波が切れても、つながれば、次の ZIP からまた取りに行く', async () => {
    const library = await opened();
    // 分ける大きさは変えられないので、大きいものを足す
    const bytes = new Uint8Array(29_000_000);
    bytes.set(pdf());
    for (const name of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) {
      await addPdf(library, bytes, name);
      await flush(library);
    }
    // 1 つ目と 2 つ目の ZIP に入るものが、1 つずつ端末にない
    const [missing, ...rest] = filesOf(library);
    await device.store.dropFiles({ accountId: 'hanako', vaultId: hanako.vaults[0]?.id ?? '' }, [
      missing?.id ?? '',
      rest.at(-1)?.id ?? '',
    ]);
    const exporting = library.exportAll();
    server.offline = true;
    const first = await exporting.next(signal);
    server.offline = false;
    expect(first.result).toBeNull();
    const { files } = await exportedBy(exporting);
    expect([...files.keys()]).toContain('自分/ほしぞら炊飯器/9.pdf');
  }, 60_000);

  it('1 つの書類だけを、開かれない形式で書き出す', async () => {
    const library = await opened();
    await addPdf(library);
    const { id, product } = only(library);
    const saved = await library.exportDocument(id, product.documents[0]?.id ?? '');
    if (typeof saved === 'string') throw new Error(saved);
    expect(saved.name).toBe('ほしぞら炊飯器の説明書.pdf');
    expect(saved.blob.type).toBe('application/octet-stream');
    expect(new Uint8Array(await saved.blob.arrayBuffer())).toEqual(pdf());
  });

  const product = (part: Partial<Product> = {}, files: Partial<ProductFile>[] = []): Product => ({
    format: 1,
    name: '炊飯器',
    warranties: [],
    documents: [
      {
        id: crypto.randomUUID(),
        type: 'manual',
        name: '説明書',
        files: files.map((file) => ({
          ...{ id: crypto.randomUUID(), key: 'secret', type: 'pdf', size: 60, pages: 1 },
          ...file,
        })),
      },
    ],
    editedAt: 1,
    ...part,
  });
  const read = (_id: string, { size }: ProductFile) => Promise.resolve(pdf(size));

  it('決めた大きさごとに分け、どれか 1 つを作り損ねても、続きから作り直せる', async () => {
    const items = [{ id: 'a', product: product({}, [{}, {}, {}]) }];
    let broken = true;
    const flaky = (id: string, file: ProductFile) => {
      if (file.id === items[0]?.product.documents[0]?.files[2]?.id && broken) {
        broken = false;
        return Promise.reject(new Error('broken'));
      }
      return read(id, file);
    };
    const exporting = exportProducts(personalOnly(items), Date.now(), flaky, 130);
    const first = await exporting.next(signal);
    expect(first.result).toBeNull();
    expect(first.name).toMatch(/-1\.zip$/);
    await expect(exporting.next(signal)).rejects.toThrow('broken');
    const { parts, files, lost } = await exportedBy(exporting);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatch(/-2\.zip$/);
    expect([...files.keys()]).toEqual(['自分/炊飯器/説明書-3.pdf']);
    expect(lost).toBe(0);
  });

  it('同じ名前や危ない名前でも、フォルダの外に出ず、上書きしない', async () => {
    const names = ['../../etc', '炊飯器', '炊飯器', 'A/B', 'a b', '\u202efdp.exe', '..', 'CON'];
    const items = names.map((name) => ({ id: name, product: product({ name }, [{}]) }));
    const { files } = await exportedBy(exportProducts(personalOnly(items), Date.now(), read));
    const paths = [...files.keys()].filter((path) => path.endsWith('.pdf'));
    expect(new Set(paths.map((path) => path.toLowerCase())).size).toBe(names.length);
    for (const path of paths) {
      expect(path.split('/')).toHaveLength(3);
      expect(path).not.toMatch(/\.\.|\\|^\/|\p{C}/u);
    }
    expect(safeName('CON')).toBe('_CON');
    expect(safeName('...')).toBe('名前なし');
  });

  it('CSV の値を、式として動かさない', async () => {
    const note = '=HYPERLINK("https://example.com")';
    const items = [
      { id: 'a', product: product({ name: '@SUM(1)', maker: '-1', model: '+1', note, price: 12 }) },
      { id: 'b', product: product({ name: '1 行目\n"2 行目"', maker: '＝1' }) },
    ];
    const { csv } = await exportedBy(exportProducts(personalOnly(items), Date.now(), read));
    expect(csv).toContain(`"'@SUM(1)",,"'-1","'+1",,12,`);
    expect(csv).toContain(`"'=HYPERLINK(""https://example.com"")"`);
    expect(csv).toContain('"1 行目\n""2 行目""",,"\'＝1"');
  });

  it.each([' ', '\u3000', '\u00A0', '\0', '\uFEFF', '\u200B', '\u202E', ' \u200B\n '])(
    'CSV の式の前に %j があっても、式として動かさない',
    async (before) => {
      const items = ['=', '+', '-', '@', '＝'].map((sign) => ({
        id: sign,
        product: product({ name: '架空の車', maker: `${before}${sign}1` }),
      }));
      const { csv } = await exportedBy(exportProducts(personalOnly(items), Date.now(), read));
      for (const sign of ['=', '+', '-', '@', '＝']) {
        expect(csv).toContain(`,"'${before}${sign}1",`);
      }
    },
  );

  it('CSV の「書類」の欄は、名前に改行があっても、書類 1 つを 1 行にする', async () => {
    const plain = product({}, [{}]);
    const documents = plain.documents.map((each) => ({ ...each, name: '架空の\n説明書' }));
    const item = { id: 'a', product: { ...plain, documents } };
    const { csv } = await exportedBy(exportProducts(personalOnly([item]), Date.now(), read));
    expect(csv).toContain('架空の 説明書');
    expect(csv).not.toContain('架空の\n説明書');
  });

  it('CSV の数と、途中に記号のある文は、そのまま書き出す', async () => {
    const maker = ' 1 - 2 = 3';
    const items = [{ id: 'a', product: product({ name: '架空の車', maker, price: -12 }) }];
    const { csv } = await exportedBy(exportProducts(personalOnly(items), Date.now(), read));
    expect(csv).toContain(`"架空の車",,"${maker}",,,-12,`);
  });

  it('見えない文字だけが違う保管庫の名前にも、番号を付ける', () => {
    expect(distinctNames(['みどり家', 'みどり家\u200B', 'みどり家\u3164', '町内会'])).toEqual([
      'みどり家',
      'みどり家\u200B (2)',
      'みどり家\u3164 (3)',
      '町内会',
    ]);
  });

  it('ZIP の検査の値が、決まった計算と同じ', () => {
    expect(crc32(bytesOf('123456789'))).toBe(0xcbf43926);
  });

  it('短い間の上限に達したら、待ってから続ける', async () => {
    const library = await opened();
    await addPdf(library);
    await flush(library);
    const second = await opened(other);
    server.fail('chunk', 'too-many-requests');
    const running = exportedBy(second.exportAll());
    await other.idle();
    server.time += 30_000;
    await other.retry();
    expect(await running).toMatchObject({ count: 1, lost: 0 });
  });
});

it('知らない項目も書き出す', async () => {
  const library = await opened();
  const { id, version, product } = only(library);
  const json = JSON.stringify({ ...product, colour: '白' });
  server.place({
    ...{ id, version: version + 1, changedAt: 1, keyVersion: 1, deletedAt: null },
    record: await sealJson(hanako, id, version + 1, json),
  });
  await library.sync({ fresh: true });
  expect((await exportedBy(library.exportAll())).json).toContain('"colour": "白"');
});
