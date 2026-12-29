// 書類の写真。暗号化して送る・切れても続ける・見る・消す・戻す。製品は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import { type Bytes, CHUNK_LENGTH } from '@torisetsu/crypto';
import {
  documentsInUse,
  pictureOf,
  type Product,
  type ProductFile,
} from '@torisetsu/domain/library';
import { LibraryError, type LibraryErrorCode } from '../src/contexts/library/application/ports.ts';
import type { NewDocument } from '../src/contexts/library/application/documents.ts';
import { listDeletedDocuments } from '../src/contexts/library/application/lists.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
  text,
} from './support/library.ts';
import { jpeg, png } from './support/photos.ts';

const DAY = 24 * 60 * 60_000;
/** 断片 3 つ分の写真 */
const LARGE = CHUNK_LENGTH * 2 + 1000;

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

/** 写真の登録を、決めた理由で断り続ける */
function refuseFiles(code: LibraryErrorCode): void {
  server.before = (method) => {
    if (method === 'registerFile') throw new LibraryError(code);
  };
}

/** 製品を 1 つ置いて、受け取り終わった端末 */
async function opened(at = device, account = hanako): Promise<Library> {
  const library = await at.open(account);
  if (library.state().entries.length === 0) {
    await library.edit().save(input());
    await flush(library);
  }
  return library;
}

const papers = (library: Library) => documentsInUse(only(library).product);
function firstFile(library: Library): ProductFile {
  const file = papers(library)[0]?.files[0];
  if (!file) throw new Error('書類がない');
  return file;
}
const read = (library: Library, file = firstFile(library)) =>
  library.openFile(only(library).id, file);
const latin1 = (bytes: Bytes) => new TextDecoder('latin1').decode(bytes);
const stored = (at = device) => [...at.store.files.values()];

async function add(library: Library, part: Partial<NewDocument> = {}): Promise<void> {
  expect(await library.addDocument(only(library).id, paper(part))).toBeNull();
}

describe('足して送る', () => {
  it('断片を送り終えてから製品を書き、もう 1 台で同じ写真を開ける', async () => {
    const library = await opened();
    await add(library, { pages: [jpeg(800, 600, LARGE), jpeg()] });
    await flush(library);
    expect(only(library)).toMatchObject({ waiting: null, unsentFiles: [], version: 2 });
    expect(server.putChunks).toHaveLength(4);
    expect(server.sent.at(-1)?.fileIds).toEqual(papers(library)[0]?.files.map(({ id }) => id));
    const second = await opened(other);
    expect(papers(second)).toEqual(papers(library));
    expect(await read(second)).toEqual({ status: 'opened', bytes: jpeg(800, 600, LARGE) });
  });

  it('端末にもサーバーにも、写真・鍵・名前を平文で残さない', async () => {
    const library = await opened();
    server.offline = true;
    const page = jpeg(800, 600, 5000);
    await add(library, { name: 'ひみつの保証書', pages: [page] });
    server.offline = false;
    await flush(library);
    const { key } = firstFile(library);
    const all = [
      ...stored().flatMap(({ chunks }) => [...chunks.values()]),
      ...[...server.files.values()].flatMap(({ chunks }) => [...chunks.values()]),
      ...server.sent.map(({ record }) => record),
      ...device.store.held().flatMap(({ copy }) => copy?.state.record ?? []),
    ];
    expect(all.length).toBeGreaterThan(3);
    for (const bytes of all) {
      const found = text(bytes);
      expect(found).not.toContain('ひみつ');
      expect(found).not.toContain(key);
      expect(latin1(bytes)).not.toContain(latin1(page.subarray(100, 200)));
    }
  });

  it('電波がなくても足せて、つながると送る', async () => {
    const library = await opened();
    server.offline = true;
    await add(library);
    await device.idle();
    expect(only(library)).toMatchObject({ waiting: { step: 'send' } });
    expect(only(library).unsentFiles).toHaveLength(1);
    expect(await read(library)).toMatchObject({ status: 'opened' });
    server.offline = false;
    await device.retry();
    expect(only(library)).toMatchObject({ waiting: null, version: 2 });
    expect((await opened(other)).state().entries[0]?.product.documents).toHaveLength(1);
  });

  it('写真を送れない間も、写真のない製品は送る', async () => {
    const library = await opened();
    refuseFiles('uploads-paused');
    await add(library);
    await library.edit().save(input({ name: '写真のない製品' }));
    await device.idle();
    const [waiting, sent] = ['ほしぞら炊飯器', '写真のない製品'].map((name) =>
      library.state().entries.find(({ product }) => product.name === name),
    );
    expect(sent?.waiting).toBeNull();
    expect(waiting?.waiting?.step).toBe('send');
    server.before = null;
    await device.retry();
    expect(library.state().unsent).toBe(0);
  });

  it('送れなかった回は、ほかの写真も送らない。止められていれば、長く間を空ける', async () => {
    const library = await opened();
    await library.edit().save(input({ name: 'もう 1 つ' }));
    await flush(library);
    server.offline = true;
    for (const { id } of library.state().entries) {
      expect(await library.addDocument(id, paper())).toBeNull();
    }
    await device.idle();
    device.timers.clear();
    server.offline = false;
    for (const code of ['uploads-paused', 'file-daily-limit'] as const) {
      refuseFiles(code);
      await library.flush();
      expect(library.state().sendProblem).toBe(code);
      expect(server.files.size).toBe(0);
      expect(Math.min(...[...device.timers.values()].map(({ delay }) => delay))).toBeGreaterThan(
        30 * 60_000,
      );
    }
  });
});

describe('途中で切れたとき', () => {
  // 登録 1 回、届いた分を聞くのが 1 回、断片が 3 つ、製品を書くのが 1 回
  const STEPS = [
    ['registerFile', 0],
    ['arrivedChunks', 0],
    ['putChunk', 0],
    ['putChunk', 1],
    ['putChunk', 2],
    ['put', 0],
  ] as const;
  const CASES = STEPS.flatMap(([method, nth]) =>
    (['fail', 'lose'] as const).flatMap((how) =>
      (['そのまま', '開き直す'] as const).map((after) => [method, nth, how, after] as const),
    ),
  );

  it.each(CASES)(
    '%s の %i 回目を %s、%s: 残りだけを送り、2 重にしない',
    async (method, nth, how, after) => {
      const library = await opened();
      let count = 0;
      server.before = (called) => {
        if (called !== method || count++ !== nth) return;
        server.before = null;
        server[how](method);
      };
      await add(library, { pages: [jpeg(800, 600, LARGE)] });
      await device.idle();
      let next = library;
      if (after === '開き直す') {
        library.close();
        device.timers.clear();
        next = device.tab();
        next.open(hanako);
        await next.sync();
      } else {
        await device.retry();
      }
      await flush(next);
      expect(next.state()).toMatchObject({ unsent: 0, lost: [] });
      expect(papers(next)).toHaveLength(1);
      expect(server.files.size).toBe(1);
      expect(server.products.size).toBe(1);
      // 応答だけを失った断片は、届いたことを確かめて、送り直さない
      expect(server.putChunks).toHaveLength(3);
      expect(new Set(server.putChunks).size).toBe(3);
      expect(await read(await opened(other))).toMatchObject({ status: 'opened' });
    },
  );

  it('2 つのタブで開いていても、1 度だけ送る', async () => {
    const library = await opened();
    const second = device.tab();
    second.open(hanako);
    await second.sync();
    await add(library, { pages: [jpeg(800, 600, LARGE)] });
    await Promise.all([library.flush(), second.flush()]);
    await device.idle();
    expect(server.putChunks).toHaveLength(3);
    expect(papers(second)).toEqual(papers(library));
  });

  it('サーバーが未完のファイルを消していたら、端末の断片から暗号化し直して送る', async () => {
    const library = await opened();
    server.fail('put');
    await add(library);
    await device.idle();
    const before = firstFile(library);
    server.files.clear();
    await device.retry();
    await flush(library);
    const after = firstFile(library);
    expect(after.id).not.toBe(before.id);
    expect(after.key).not.toBe(before.key);
    expect(library.state()).toMatchObject({ unsent: 0, lost: [] });
    expect(await read(await opened(other))).toEqual({ status: 'opened', bytes: jpeg() });
    expect(stored()).toHaveLength(1);
  });

  it('同じ ID がもう使われていたら、新しい ID で送り直す', async () => {
    const library = await opened();
    server.fail('registerFile', 'file-id-taken');
    await add(library);
    await flush(library);
    expect(library.state().unsent).toBe(0);
    expect(server.files.size).toBe(1);
  });

  it('端末からも消えていたら、理由を出して待つ。写真なしで送れる', async () => {
    const library = await opened();
    server.offline = true;
    await library.addDocument(only(library).id, paper());
    const editor = library.edit(only(library).id);
    await editor.save({ ...toInput(editor.start), note: '残すメモ' });
    await device.idle();
    device.store.files.clear();
    server.offline = false;
    await device.retry();
    const { id, waiting } = only(library);
    if (waiting?.step !== 'refused') throw new Error('待っていない');
    expect(waiting.reason).toBe('file-lost');
    expect(await library.sendWithoutFiles(id, waiting.seen)).toBeNull();
    await flush(library);
    expect(only(library)).toMatchObject({ waiting: null, product: { note: '残すメモ' } });
    expect(papers(library)).toHaveLength(0);
  });

  it('いっぱいなら脇に置き、空けてから送り直せる', async () => {
    const library = await opened();
    server.fail('registerFile', 'file-storage-full');
    await add(library);
    await device.idle();
    const { id, waiting } = only(library);
    if (waiting?.step !== 'refused') throw new Error('待っていない');
    expect(waiting.reason).toBe('file-storage-full');
    expect(stored()).toHaveLength(1);
    expect(await library.retry(id, waiting.seen)).toBeNull();
    await flush(library);
    expect(only(library).waiting).toBeNull();
  });

  it('ほかの端末が完全に消したファイルを指していたら、外して伝える', async () => {
    const library = await opened();
    await add(library);
    await flush(library);
    server.files.clear();
    device.store.files.clear();
    const editor = library.edit(only(library).id);
    await editor.save({ ...toInput(editor.start), note: 'メモ' });
    await flush(library);
    expect(only(library)).toMatchObject({
      waiting: null,
      product: { note: 'メモ', documents: [] },
    });
    expect(library.state().lost).toEqual([{ product: 'ほしぞら炊飯器', document: '保証書' }]);
    library.dismissLost();
    expect(library.state().lost).toEqual([]);
  });
});

describe('端末を読めない', () => {
  /** 次の 1 回だけ、断片を読めない */
  function failOnce(): void {
    const read = device.store.chunk.bind(device.store);
    let left = 1;
    device.store.chunk = (...args) =>
      left-- > 0 ? Promise.reject(new Error('lost')) : read(...args);
  }

  it('送るときに 1 度読めなくても、消えたことにせず、次の機会に送る', async () => {
    const library = await opened();
    server.offline = true;
    await library.addDocument(only(library).id, paper({ pages: [jpeg(), jpeg()] }));
    await device.idle();
    server.offline = false;
    failOnce();
    await device.retry();
    expect(only(library).waiting?.step).toBe('send');
    await device.retry();
    expect(only(library).waiting).toBeNull();
    expect(papers(library)[0]?.files).toHaveLength(2);
  });

  it('消えた写真だけを外して送り、残っている写真は送る', async () => {
    const library = await opened();
    server.offline = true;
    await library.addDocument(only(library).id, paper({ pages: [jpeg(), jpeg()] }));
    await library.addDocument(only(library).id, paper({ name: 'レシート' }));
    await device.idle();
    const [lost] = papers(library)[0]?.files ?? [];
    for (const key of [...device.store.files.keys()]) {
      if (key.endsWith(` ${lost?.id ?? ''}`)) device.store.files.delete(key);
    }
    server.offline = false;
    await device.retry();
    const { id, waiting } = only(library);
    expect(waiting).toMatchObject({ step: 'refused', reason: 'file-lost' });
    const { seen } = waiting as { seen: string };
    expect(await library.sendWithoutFiles(id, seen)).toBeNull();
    await flush(library);
    expect(papers(library).map(({ files }) => files.length)).toEqual([1, 1]);
    expect([...server.files.values()].filter(({ product }) => product === id)).toHaveLength(2);
  });

  it('端末の控えを読めなければ、サーバーから取って開く', async () => {
    const library = await opened();
    await library.addDocument(only(library).id, paper());
    await flush(library);
    failOnce();
    expect(await read(library)).toMatchObject({ status: 'opened' });
  });

  it('控えを端末に置けなくても、続けて取りに行かない', async () => {
    const library = await opened();
    await library.addDocument(only(library).id, paper());
    await flush(library);
    const second = await opened(other);
    other.store.full = true;
    expect(await read(second)).toMatchObject({ status: 'opened' });
    expect(await read(second)).toMatchObject({ status: 'opened' });
    expect(server.gotChunks).toHaveLength(1);
  });
});

describe('写真を送れない間', () => {
  /** 断片を受け取る所が、失敗し続ける。数えるのは、試した回数 */
  function breakUploads(): () => number {
    let tries = 0;
    server.before = (method) => {
      if (method !== 'putChunk') return;
      tries += 1;
      throw new LibraryError('trouble');
    };
    return () => tries;
  }
  const delays = () => [...device.timers.values()].map(({ delay }) => delay);

  it('保存や受け取りのたびには試さず、間を空ける。写真のない製品は送る', async () => {
    const library = await opened();
    const tries = breakUploads();
    await library.addDocument(only(library).id, paper());
    await device.idle();
    expect(tries()).toBe(1);
    for (const name of ['そらいろ掃除機', 'つきよ電子レンジ']) {
      await library.edit().save(input({ name }));
      await library.sync();
      await device.idle();
    }
    expect(tries()).toBe(1);
    expect(library.state()).toMatchObject({ unsent: 1, sendProblem: 'trouble' });
    // 時間がたてば、また試す
    await device.retry();
    expect(tries()).toBe(2);
    expect(delays()).toEqual([15_000]);
  });

  /** 写真を待つ製品を 2 つ置く。電波はない */
  async function twoWaiting(): Promise<{ library: Library; first: string }> {
    const library = await opened();
    await library.edit().save(input({ name: 'そらいろ掃除機' }));
    await flush(library);
    server.offline = true;
    for (const { id } of library.state().entries) await library.addDocument(id, paper());
    await device.idle();
    server.offline = false;
    const [entry] = library.state().entries;
    return { library, first: entry?.product.documents[0]?.files[0]?.id ?? '' };
  }

  it('先の製品の断片をずっと読めなくても、後ろの製品の写真は送る', async () => {
    const { library, first } = await twoWaiting();
    const readChunk = device.store.chunk.bind(device.store);
    device.store.chunk = (place, id, index) =>
      id === first ? Promise.reject(new Error('broken')) : readChunk(place, id, index);
    await device.retry();
    expect(library.state().unsent).toBe(1);
    expect(library.state().entries[0]?.waiting?.step).toBe('send');
  });

  it('1 つの製品の写真だけをサーバーが受け取れなくても、次の回にほかの製品を送る', async () => {
    const { library } = await twoWaiting();
    const refused: string[] = [];
    // 最初に登録したファイルの断片だけを、受け取らない
    server.before = (method) => {
      if (method !== 'putChunk') return;
      const [file] = server.files.keys();
      if (server.files.size === 1 && file !== undefined) {
        refused.push(file);
        throw new LibraryError('trouble');
      }
    };
    await device.retry();
    expect(library.state().unsent).toBe(2);
    await library.sync({ resend: true });
    await device.idle();
    expect(refused).toHaveLength(1);
    expect(library.state().unsent).toBe(0);
  });

  it('送っている間に送り直しを頼み、受け取りに失敗しても、写真を送る予定を失わない', async () => {
    const library = await opened();
    breakUploads();
    await library.addDocument(only(library).id, paper());
    await device.idle();
    const held = server.hold('put');
    await library.edit().save(input({ name: 'そらいろ掃除機' }));
    await held.reached;
    // 送り終わった後の受け取りも失敗する
    server.fail('list');
    server.fail('list');
    await library.sync({ fresh: true, resend: true });
    held.release();
    await device.idle();
    expect(library.state().unsent).toBe(0);
  });

  it('つながり直すか、本人が送り直すと、すぐに送る', async () => {
    const library = await opened();
    const tries = breakUploads();
    await library.addDocument(only(library).id, paper());
    await device.idle();
    await library.sync({ resend: true });
    await device.idle();
    expect(tries()).toBe(2);
    server.before = null;
    expect(await library.flush()).toBe(true);
  });

  it('ほかの製品の失敗で、写真を試すまでの間隔が短くならない', async () => {
    const library = await opened();
    refuseFiles('file-daily-limit');
    await library.addDocument(only(library).id, paper());
    await device.idle();
    server.fail('put');
    await library.edit().save(input({ name: 'そらいろ掃除機' }));
    await device.idle();
    expect(delays()[0]).toBeLessThan(60 * 60_000);
    await device.retry();
    expect(delays()).toEqual([60 * 60_000]);
    expect(library.state().unsent).toBe(1);
  });
});

describe('変更の重なり', () => {
  it('2 台が別々に足した書類は、どちらも残る', async () => {
    const [mine, theirs] = [await opened(), await opened(other)];
    server.offline = true;
    await add(mine, { name: '1 台目の保証書' });
    server.offline = false;
    await add(theirs, { name: '2 台目の保証書' });
    await flush(theirs);
    await device.retry();
    await flush(mine);
    await theirs.sync({ fresh: true });
    expect(
      papers(mine)
        .map(({ name }) => name)
        .sort(),
    ).toEqual(['1 台目の保証書', '2 台目の保証書']);
    expect(papers(theirs)).toEqual(papers(mine));
  });

  it('送っている間に直しても、写真を送り直さない', async () => {
    const library = await opened();
    const held = server.hold('put');
    await add(library);
    await held.reached;
    const editor = library.edit(only(library).id);
    await editor.save({ ...toInput(editor.start), note: 'メモ' });
    held.release();
    await flush(library);
    expect(only(library)).toMatchObject({ waiting: null, product: { note: 'メモ' } });
    expect(server.putChunks).toHaveLength(1);
    expect(papers(library)).toHaveLength(1);
  });

  it('まとめて 40 枚を超えても、書類を 1 つずつ消して送れる', async () => {
    const mine = await opened();
    const theirs = await opened(other);
    const pages = Array.from({ length: 15 }, () => jpeg());
    server.offline = true;
    for (const name of ['a', 'b']) await mine.addDocument(only(mine).id, paper({ name, pages }));
    await device.idle();
    server.offline = false;
    for (const name of ['c', 'd']) {
      await theirs.addDocument(only(theirs).id, paper({ name, pages }));
    }
    await flush(theirs);
    await flush(mine);
    const { id, waiting } = only(mine);
    expect(waiting).toMatchObject({ step: 'refused', reason: 'too-many-files' });
    expect(await mine.addDocument(id, paper())).toBe('too-many-files');
    // まだ多いままでも、減らすことと、ほかの項目を直すことはできる
    const editor = mine.edit(id);
    const edited = { ...toInput(only(mine).product as Product), note: 'メモ' };
    expect(await editor.save(edited)).toEqual({ status: 'saved', id });
    for (const { id: documentId } of papers(mine).slice(0, 2)) {
      expect(await mine.removeDocument(id, documentId)).toBeNull();
    }
    await flush(mine);
    expect(only(mine).waiting).toBeNull();
    expect(papers(mine)).toHaveLength(2);
  });

  it('1 つの製品に 41 枚目は足せない', async () => {
    const library = await opened();
    await add(library, { pages: Array.from({ length: 40 }, () => jpeg()) });
    expect(await library.addDocument(only(library).id, paper())).toBe('too-many-files');
    expect(stored()).toHaveLength(40);
  });
});

describe('やめる・消す・戻す', () => {
  it('送る前にやめると、端末からもサーバーからも消える', async () => {
    const library = await opened();
    server.fail('putChunk');
    await add(library);
    await device.idle();
    expect(server.files.size).toBe(1);
    expect(await library.removeDocument(only(library).id, papers(library)[0]?.id ?? '')).toBeNull();
    await flush(library);
    expect(only(library)).toMatchObject({ waiting: null, product: { documents: [] } });
    expect(stored()).toHaveLength(0);
    expect(server.files.size).toBe(0);
  });

  it('断片を送っている途中でやめても、残りを送らない', async () => {
    const library = await opened();
    const held = server.hold('putChunk');
    await add(library, { pages: [jpeg(800, 600, LARGE)] });
    await held.reached;
    await library.removeDocument(only(library).id, papers(library)[0]?.id ?? '');
    held.release();
    await flush(library);
    expect(server.putChunks.length).toBeLessThan(3);
    expect(library.state()).toMatchObject({ unsent: 0, lost: [] });
    expect(papers(library)).toHaveLength(0);
  });

  it('送る前に替えた写真は、開けないまま「消したもの」に残さない', async () => {
    const library = await opened();
    const photo = paper({ type: 'other', name: '製品の写真', thumbnail: jpeg(96, 96) });
    server.offline = true;
    await library.addDocument(only(library).id, photo);
    await library.addDocument(only(library).id, photo);
    await device.idle();
    expect(device.store.files.size).toBe(1);
    server.offline = false;
    await flush(library);
    expect(only(library).product.documents).toHaveLength(1);
    expect(server.files.size).toBe(1);
  });

  it.each(['書けた', '書けていない'])(
    '送っている間に足した書類を消すと、すぐに外す (%s)',
    async (result) => {
      const library = await opened();
      const { id } = only(library);
      const held = server.hold('put');
      await library.addDocument(id, paper());
      await held.reached;
      await library.addDocument(id, paper({ name: 'レシート' }));
      const added = papers(library).find(({ name }) => name === 'レシート');
      if (result === '書けていない') server.fail('put', 'version-conflict');
      expect(await library.removeDocument(id, added?.id ?? '')).toBeNull();
      held.release();
      await flush(library);
      expect(only(library).product.documents.map(({ name }) => name)).toEqual(['保証書']);
      expect(only(library).waiting).toBeNull();
    },
  );

  it('送っている間に消した書類が書けていなければ、「消したもの」に残さない', async () => {
    const library = await opened();
    const { id } = only(library);
    const held = server.hold('put');
    await library.addDocument(id, paper());
    await held.reached;
    server.fail('put', 'version-conflict');
    expect(await library.removeDocument(id, papers(library)[0]?.id ?? '')).toBeNull();
    held.release();
    await flush(library);
    expect(only(library).product.documents).toEqual([]);
    expect(only(library).waiting).toBeNull();
    expect(device.store.files.size).toBe(0);
  });

  it('戻したことをまだ送っていなければ、なくなったとは言わず、送ると開ける', async () => {
    const library = await opened();
    const { id } = only(library);
    await library.addDocument(id, paper());
    await flush(library);
    const document = papers(library)[0];
    await library.removeDocument(id, document?.id ?? '');
    await flush(library);
    const second = await opened(other);
    server.before = (method) => {
      if (method === 'put') throw new LibraryError('trouble');
    };
    await second.restoreDocument(id, document?.id ?? '');
    await other.idle();
    expect(await read(second)).toEqual({ status: 'failed', problem: 'unsent' });
    server.before = null;
    await flush(second);
    expect(await read(second)).toMatchObject({ status: 'opened' });
  });

  it('変更を捨てると、送っていない写真も端末から消える', async () => {
    const library = await opened();
    server.fail('registerFile', 'file-storage-full');
    await add(library);
    await device.idle();
    const { id, waiting } = only(library);
    if (!waiting) throw new Error('待っていない');
    expect(await library.discard(id, waiting.seen)).toBeNull();
    expect(stored()).toHaveLength(0);
    expect(papers(library)).toHaveLength(0);
  });

  it('消した書類は戻せて、ほかの端末でも開ける', async () => {
    const library = await opened();
    await add(library);
    await flush(library);
    const { id } = only(library);
    const documentId = papers(library)[0]?.id ?? '';
    await library.removeDocument(id, documentId);
    await flush(library);
    expect(papers(library)).toHaveLength(0);
    expect(server.sent.at(-1)?.fileIds).toEqual([]);
    expect(await library.restoreDocument(id, documentId)).toBeNull();
    await flush(library);
    expect(server.sent.at(-1)?.fileIds).toHaveLength(1);
    expect(await read(await opened(other))).toMatchObject({ status: 'opened' });
  });

  it('完全に消すと、サーバーと端末からファイルが消える', async () => {
    const library = await opened();
    await add(library);
    await flush(library);
    const { id } = only(library);
    const documentId = papers(library)[0]?.id ?? '';
    expect(await library.purgeDocument(id, documentId)).toBe('changed');
    await library.removeDocument(id, documentId);
    expect(await library.purgeDocument(id, documentId)).toBeNull();
    await flush(library);
    expect(server.files.size).toBe(0);
    expect(stored()).toHaveLength(0);
    expect(only(library).product.documents).toEqual([]);
  });

  it('完全に消す前に、ほかの端末が戻していたら、消さない', async () => {
    const library = await opened();
    await add(library);
    await flush(library);
    const { id } = only(library);
    const documentId = papers(library)[0]?.id ?? '';
    await library.removeDocument(id, documentId);
    await flush(library);
    const second = await opened(other);
    await second.restoreDocument(id, documentId);
    await flush(second);
    expect(await library.purgeDocument(id, documentId)).toBe('changed');
    expect(server.files.size).toBe(1);
    expect(papers(library)).toHaveLength(1);
  });
});

describe('消した書類の期限と、端末の時計のずれ', () => {
  const all = (library: Library) => only(library).product.documents.map(({ name }) => name);
  const listed = (library: Library) =>
    listDeletedDocuments(library.state().entries).map(({ document }) => document.name);
  const idOf = (library: Library, name: string) =>
    only(library).product.documents.find((found) => found.name === name)?.id ?? '';

  /** 保証書とレシートを足し、保証書だけを消した */
  async function removedOne() {
    const library = await opened();
    await add(library);
    await add(library, { name: 'レシート' });
    await flush(library);
    expect(await library.removeDocument(only(library).id, idOf(library, '保証書'))).toBeNull();
    await flush(library);
    return library;
  }

  it.each([400, 31, -31, -400])(
    '時計が %i 日ずれた端末で同じ製品の書類を変えても、消したばかりの書類を戻せる',
    async (days) => {
      const library = await removedOne();
      server.time += DAY;
      other.skew = days * DAY;
      const second = await opened(other);
      expect(listed(second)).toEqual(['保証書']);
      await add(second, { name: '説明書' });
      await second.removeDocument(only(second).id, idOf(second, 'レシート'));
      await second.restoreDocument(only(second).id, idOf(second, 'レシート'));
      await flush(second);
      await library.sync({ fresh: true });
      expect(all(library)).toEqual(['保証書', 'レシート', '説明書']);
      await library.restoreDocument(only(library).id, idOf(library, '保証書'));
      await flush(library);
      expect(papers(library)).toHaveLength(3);
      expect(library.state().lost).toEqual([]);
    },
  );

  it.each([-400, 400])(
    '時計が %i 日ずれた端末で消しても、ほかの端末は早く外さない',
    async (days) => {
      device.skew = days * DAY;
      await removedOne();
      server.time += 29 * DAY;
      const second = await opened(other);
      expect(listed(second)).toEqual(['保証書']);
      await add(second, { name: '説明書' });
      await flush(second);
      expect(all(second)).toContain('保証書');
    },
  );

  it('時計が遅れた端末で消しても、消した日時はサーバーの時計より前にしない', async () => {
    device.skew = -400 * DAY;
    const library = await removedOne();
    // 前の版の画面は、この日時から 30 日で外す
    expect(only(library).product.documents[0]?.deletedAt).toBe(server.time);
  });

  it.each([0, 400, -400])(
    'サーバーで本当に過ぎた書類は、一覧に出さず、次に直したときに外れる (時計のずれ %i 日)',
    async (days) => {
      await removedOne();
      server.time += 31 * DAY;
      other.skew = days * DAY;
      const second = await opened(other);
      expect(listed(second)).toEqual([]);
      const { id, version } = only(second);
      // 見ただけや、何も直さない保存では、送らない
      const same = second.edit(id);
      await same.save(toInput(same.start));
      await flush(second);
      expect(only(second).version).toBe(version);
      const editor = second.edit(id);
      await editor.save({ ...toInput(editor.start), note: 'メモ' });
      await flush(second);
      expect(all(second)).toEqual(['レシート']);
    },
  );

  it('時計が遅れた端末で、消したことを送ってから受け取るまでの間に直しても、外さない', async () => {
    device.skew = -400 * DAY;
    const library = await opened();
    await add(library);
    await flush(library);
    const sending = server.hold('put');
    await library.removeDocument(only(library).id, idOf(library, '保証書'));
    await sending.reached;
    const receiving = server.hold('list');
    sending.release();
    await receiving.reached;
    await add(library, { name: '説明書' });
    receiving.release();
    await flush(library);
    expect(all(library)).toEqual(['保証書', '説明書']);
  });

  it('途中のページまでしか受け取っていなければ、古い控えで期限を決めない', async () => {
    const library = await removedOne();
    const second = await opened(other);
    server.time += 10 * DAY;
    await library.edit().save(input({ name: 'そらいろ掃除機' }));
    await flush(library);
    const kettle = library.state().entries.find(({ product }) => product.documents.length > 0);
    if (!kettle) throw new Error('製品がない');
    server.time += 10 * DAY;
    const documentId = kettle.product.documents[0]?.id ?? '';
    await library.restoreDocument(kettle.id, documentId);
    await flush(library);
    server.time += 12 * DAY;
    server.pageSize = 1;
    const [reached, released] = [
      Promise.withResolvers<undefined>(),
      Promise.withResolvers<undefined>(),
    ];
    let lists = 0;
    server.before = (method) => {
      if (method !== 'list') return;
      lists += 1;
      if (lists !== 2) return;
      reached.resolve(undefined);
      return released.promise;
    };
    const syncing = second.sync({ fresh: true });
    await reached.promise;
    await second.addDocument(kettle.id, paper({ name: '説明書' }));
    const held = second.state().entries.find(({ id }) => id === kettle.id);
    expect(held?.product.documents.map(({ id }) => id)).toContain(documentId);
    released.resolve(undefined);
    await syncing;
    await flush(second);
  });

  it('受け取る前に時計の遅れた端末で消しても、控えの版より前の日時にしない', async () => {
    const library = await opened();
    await add(library);
    await flush(library);
    server.offline = true;
    device.skew = -400 * DAY;
    const again = device.tab();
    again.open(hanako);
    await again.sync();
    await again.removeDocument(only(again).id, idOf(again, '保証書'));
    expect(only(again).product.documents[0]?.deletedAt).toBe(server.time);
  });

  it('サーバーを前の時点に戻しても、版の日時を進めてあれば外さない。重なりにも出さない', async () => {
    const library = await removedOne();
    const before = new Map(server.products);
    const { id } = only(library);
    const editor = library.edit(id);
    await editor.save({ ...toInput(editor.start), note: 'メモ' });
    await flush(library);
    server.time += 35 * DAY;
    // docs/release.md の手順 4
    server.rollBack(
      new Map([...before].map(([key, state]) => [key, { ...state, changedAt: server.time }])),
    );
    expect(listed(await opened(other))).toEqual(['保証書']);
    await library.sync({ fresh: true });
    server.time += 31 * DAY;
    await library.sync({ fresh: true });
    await library.addLink(id, { type: 'other', name: 'サイト', url: 'https://example.com/' });
    const { waiting } = only(library);
    expect(waiting?.step).toBe('choose');
    const keys = waiting?.step === 'choose' ? waiting.conflicts.map(({ item }) => item) : [];
    expect(keys).not.toContain('document');
  });

  it('サーバーの日時が分からなければ、外さない', async () => {
    await removedOne();
    server.time += 400 * DAY;
    server.offline = true;
    const again = device.tab();
    again.open(hanako);
    await again.sync();
    await add(again, { name: '説明書' });
    expect(all(again)).toEqual(['保証書', 'レシート', '説明書']);
  });

  it('外す変更を送る前に、ほかの端末が書類を直していても、戻したものは残る', async () => {
    await removedOne();
    server.time += 31 * DAY;
    const [mine, theirs] = [await device.open(hanako), await other.open(hanako)];
    // まだ片付いていなかったファイルを、控えが期限を知る前の画面が戻した
    server.offline = true;
    await add(mine, { name: '説明書' });
    expect(all(mine)).toEqual(['レシート', '説明書']);
    server.offline = false;
    await theirs.restoreDocument(only(theirs).id, idOf(theirs, '保証書'));
    await flush(theirs);
    await device.retry();
    await flush(mine);
    expect(
      papers(mine)
        .map(({ name }) => name)
        .sort(),
    ).toEqual(['レシート', '保証書', '説明書'].sort());
  });
});

describe('製品の写真', () => {
  const photo = (thumbnail = jpeg(128, 96)): Partial<NewDocument> => ({
    type: 'other',
    name: '製品の写真',
    thumbnail,
  });

  it('もう 1 台の一覧では、小さな絵だけで描き、ファイルを取りに行かない', async () => {
    const library = await opened();
    await add(library, photo());
    await flush(library);
    const second = await opened(other);
    expect(pictureOf(only(second).product)?.documentId).toBe(papers(second)[0]?.id);
    expect(server.gotChunks).toEqual([]);
  });

  it('書類を消すと、小さな絵も消える', async () => {
    const library = await opened();
    await add(library, photo());
    await library.removeDocument(only(library).id, papers(library)[0]?.id ?? '');
    await flush(library);
    expect(only(library).product).not.toHaveProperty('picture');
  });

  it('大きすぎる絵や、JPEG でない絵は付けない', async () => {
    const library = await opened();
    for (const thumbnail of [jpeg(129, 1), jpeg(128, 96, 4097), png(10, 10)]) {
      expect(await library.addDocument(only(library).id, paper(photo(thumbnail)))).toBe('invalid');
    }
    expect(stored()).toHaveLength(0);
  });

  it('40 枚の書類と写真を付けても、記録は 31 KiB に収まる', async () => {
    const library = await opened();
    await add(library, { pages: Array.from({ length: 39 }, () => jpeg()) });
    await add(library, photo(jpeg(128, 96, 4096)));
    await flush(library);
    expect(only(library)).toMatchObject({ waiting: null });
    expect(server.sent.at(-1)?.record.length).toBeLessThan(20 * 1024);
  });
});

describe('見る', () => {
  async function withPaper(length = LARGE) {
    const library = await opened();
    await add(library, { pages: [jpeg(800, 600, length)] });
    await flush(library);
    return { library, second: await opened(other) };
  }

  it('開いたものは暗号文のまま端末に置き、電波がなくても見られる', async () => {
    const { second } = await withPaper();
    expect(await read(second)).toMatchObject({ status: 'opened' });
    expect(server.gotChunks).toHaveLength(3);
    server.offline = true;
    const again = other.tab();
    again.open(hanako);
    await again.sync();
    expect(await read(again)).toMatchObject({ status: 'opened' });
    expect(server.gotChunks).toHaveLength(3);
  });

  it('開いている途中で書類が完全に消えたら、端末に控えを残さない', async () => {
    const library = await opened();
    await library.addDocument(only(library).id, paper());
    await flush(library);
    const second = await opened(other);
    const { id: fileId } = firstFile(library);
    const answered = {
      ...(server.files.get(fileId) ?? { bytes: 0, chunks: new Map(), product: '' }),
    };
    const held = server.hold('chunk');
    const reading = read(second);
    await held.reached;
    const [document] = papers(library);
    await library.removeDocument(only(library).id, document?.id ?? '');
    await flush(library);
    expect(await library.purgeDocument(only(library).id, document?.id ?? '')).toBeNull();
    await flush(library);
    await second.sync({ fresh: true });
    // 消える前に送り出した答えが、後から届く
    server.files.set(fileId, answered);
    held.release();
    expect(await reading).toEqual({ status: 'failed', problem: 'changed' });
    expect(stored(other)).toHaveLength(0);
  });

  it('同じ写真を続けて頼んでも、取りに行くのは 1 度だけ', async () => {
    const { second } = await withPaper();
    await Promise.all([read(second), read(second), read(second)]);
    expect(server.gotChunks).toHaveLength(3);
  });

  it('途中で切れたら、残りの断片だけを取る', async () => {
    const { second } = await withPaper();
    let count = 0;
    server.before = (method) => {
      if (method === 'chunk' && count++ === 1) server.fail('chunk');
    };
    expect(await read(second)).toEqual({ status: 'failed', problem: 'unreachable' });
    server.before = null;
    expect(await read(second)).toMatchObject({ status: 'opened' });
    expect(new Set(server.gotChunks).size).toBe(server.gotChunks.length);
  });

  it('開いている途中で、抜けた保管庫が片付いて開き直しても、続けて開ける', async () => {
    const library = await opened();
    await add(library);
    await flush(library);
    const { id } = only(library);
    const file = firstFile(library);
    const [reading, held] = [
      Promise.withResolvers<undefined>(),
      Promise.withResolvers<undefined>(),
    ];
    const chunk = device.store.chunk.bind(device.store);
    device.store.chunk = async (...args) => {
      device.store.chunk = chunk;
      reading.resolve(undefined);
      await held.promise;
      return chunk(...args);
    };
    const before = library.openFile(id, file);
    await reading.promise;
    const [left] = (await newAccount('left')).vaults;
    if (!left) throw new Error('保管庫がない');
    library.open({ ...hanako, ended: [left] });
    // 前の画面で開いていた分は、開き直した後に終わる
    held.resolve(undefined);
    expect(await before).toMatchObject({ status: 'failed' });
    await library.sync();
    expect(await read(library, file)).toEqual({ status: 'opened', bytes: jpeg() });
  });

  it('開き直している最中に頼んで失敗しても、開き直した後に開ける', async () => {
    const library = await opened();
    await add(library);
    await flush(library);
    const { id } = only(library);
    const file = firstFile(library);
    const [left] = (await newAccount('left')).vaults;
    if (!left) throw new Error('保管庫がない');
    library.open({ ...hanako, ended: [left] });
    expect(await library.openFile(id, file)).toMatchObject({ status: 'failed' });
    await library.sync();
    expect(await read(library, file)).toEqual({ status: 'opened', bytes: jpeg() });
  });

  it('断られたら、しばらく取りに行かない', async () => {
    const { second } = await withPaper();
    let calls = 0;
    server.before = (method) => {
      if (method === 'chunk') calls += 1;
    };
    server.fail('chunk', 'file-daily-limit');
    const failed = { status: 'failed', problem: 'file-daily-limit' };
    expect(await read(second)).toEqual(failed);
    expect(await read(second)).toEqual(failed);
    expect(calls).toBe(1);
    server.time += 60_000;
    expect(await read(second)).toMatchObject({ status: 'opened' });
  });

  const TAMPERS: [string, (chunks: Map<number, Bytes>) => void][] = [
    ['別のものに替えた', (chunks) => chunks.set(0, chunks.get(1)?.slice() ?? new Uint8Array())],
    [
      '並べ替えた',
      (chunks) => {
        const [first, second] = [chunks.get(0), chunks.get(1)];
        if (!first || !second) throw new Error('断片がない');
        chunks.set(0, second).set(1, first);
      },
    ],
    ['短くした', (chunks) => chunks.set(2, chunks.get(2)?.slice(0, -1) ?? new Uint8Array())],
    [
      '1 バイトだけ変えた',
      (chunks) => {
        const chunk = chunks.get(1)?.slice() ?? new Uint8Array(1);
        chunk[100] = (chunk[100] ?? 0) ^ 1;
        chunks.set(1, chunk);
      },
    ],
  ];
  it.each(TAMPERS)('サーバーが断片を%sものは開かず、端末にも残さない', async (_, tamper) => {
    const { second } = await withPaper();
    for (const { chunks } of server.files.values()) tamper(chunks);
    expect(await read(second)).toMatchObject({ status: 'failed' });
    server.time += DAY;
    expect(await read(second)).toMatchObject({ status: 'failed' });
  });

  it.each(TAMPERS)('端末の控えの断片を%sら、取り直して開く', async (_, tamper) => {
    const { second } = await withPaper();
    await read(second);
    for (const { chunks } of stored(other)) tamper(chunks);
    expect(await read(second)).toMatchObject({ status: 'opened' });
  });

  it.each([
    ['HTML', new TextEncoder().encode('<script>alert(1)</script>')],
    ['PNG', png(10, 10)],
    ['大きすぎる画素数', jpeg(65_535, 65_535)],
  ])('正しく暗号化してあっても、中身が%sなら見せない', async (_, bytes) => {
    const library = await opened();
    // この画面からは入れられない。決まりを破る端末の真似
    expect(await library.addDocument(only(library).id, paper({ pages: [bytes] }))).toBe('invalid');
    const { createFileShelf, createMemoryFiles, encryptedBytes } =
      await import('../src/contexts/library/application/files.ts');
    const memory = createMemoryFiles();
    const [vault] = hanako.vaults;
    const place = { accountId: 'hanako', vaultId: vault?.id ?? '' };
    const kept = { memory, kept: () => false, now: () => 0 };
    const file = await createFileShelf(device.store, place, kept).seal(bytes, {
      type: 'jpeg',
      pages: 1,
    });
    if (!file) throw new Error('置けない');
    const chunk = memory.chunk(file.id, 0);
    if (!chunk) throw new Error('断片がない');
    server.files.set(file.id, {
      bytes: encryptedBytes(file.size),
      chunks: new Map([[0, chunk]]),
      product: only(library).id,
    });
    expect(await read(library, file)).toEqual({ status: 'failed', problem: 'broken-file' });
  });
});

describe('端末の置き場所', () => {
  it('空きがなければ何も足さず、送信待ちと製品を失わない', async () => {
    const library = await opened();
    server.offline = true;
    await add(library, { name: '前からある書類' });
    device.store.room = 10;
    expect(await library.addDocument(only(library).id, paper())).toBe('not-kept');
    device.store.room = Infinity;
    device.store.full = true;
    expect(await library.addDocument(only(library).id, paper())).toBe('not-kept');
    device.store.full = false;
    expect(papers(library)).toHaveLength(1);
    server.offline = false;
    await device.retry();
    await flush(library);
    expect(server.files.size).toBe(1);
    expect(library.state().unsent).toBe(0);
  });

  it('覚えない端末では、送り終わっても端末に何も置かない', async () => {
    const borrowed = new FakeDevice(server, []);
    const account = { ...hanako, remembered: false };
    const library = await opened(borrowed, account);
    await add(library);
    await flush(library);
    expect(await read(library)).toMatchObject({ status: 'opened' });
    expect(borrowed.store.files.size).toBe(0);
    expect(server.gotChunks).toEqual([]);
  });

  it('覚えない端末で撮った写真は、同じ人が開き直しても残る', async () => {
    const borrowed = new FakeDevice(server, []);
    const account = { ...hanako, remembered: false };
    const library = await opened(borrowed, account);
    server.offline = true;
    await add(library);
    await borrowed.idle();
    borrowed.remembered = ['hanako'];
    library.open(hanako);
    await library.sync();
    await borrowed.idle();
    expect(only(library).unsentFiles).toHaveLength(1);
    expect(borrowed.store.files.size).toBe(1);
    server.offline = false;
    await borrowed.retry();
    await flush(library);
    expect(library.state().unsent).toBe(0);
    expect(await read(await opened(other))).toMatchObject({ status: 'opened' });
  });

  it('まだ送っていない写真も書き出し、端末から消えていれば、消してよいものに数えない', async () => {
    const library = await opened();
    server.offline = true;
    await add(library);
    await device.idle();
    const [revision] = library.openedRevisions();
    const exported = await exportedBy(library.exportOpened());
    expect(exported).toMatchObject({ count: 1, lost: 0, revisions: [revision] });
    expect(exported.files.get('自分/ほしぞら炊飯器/保証書.jpg')).toEqual(jpeg());
    device.store.files.clear();
    const without = await exportedBy(library.exportOpened());
    expect(without).toMatchObject({ count: 1, lost: 1, revisions: [] });
    expect(text(without.files.get('入らなかったもの.txt'))).toContain('保証書.jpg');
  });

  it('引き継いだ分と、鍵だけが残った分も、写真と一緒に書き出せる', async () => {
    const library = await opened();
    server.offline = true;
    await library.addDocument(only(library).id, paper());
    await device.idle();
    library.close();
    const next = device.tab();
    const left = await exportedBy(await next.exportLeft('hanako', hanako.vaults));
    const [group] = await next.unsent();
    expect(left).toMatchObject({ lost: 0, revisions: group?.revisions });
    expect(left.files.get('自分/ほしぞら炊飯器/保証書.jpg')).toEqual(jpeg());
    next.open({ ...hanako, remembered: false });
    await next.sync();
    await device.idle();
    const { revisions, files } = await exportedBy(next.exportOpened());
    expect(files.get('自分/ほしぞら炊飯器/保証書.jpg')).toEqual(jpeg());
    expect(next.openedRevisions().every((revision) => revisions.includes(revision))).toBe(true);
  });

  it('作りかけのまま残ったファイルは、1 日たってから消す。送信待ちのものは消さない', async () => {
    const library = await opened();
    server.offline = true;
    await add(library);
    await device.idle();
    const place = { accountId: 'hanako', vaultId: hanako.vaults[0]?.id ?? '' };
    const draft = { id: crypto.randomUUID(), openedAt: null, now: server.time };
    await device.store.keepChunk(place, draft, 0, new Uint8Array(10));
    await opened();
    expect(stored()).toHaveLength(2);
    server.time += DAY + 1;
    await opened();
    await device.idle();
    expect(stored()).toHaveLength(1);
    expect(await read(library)).toMatchObject({ status: 'opened' });
  });
});

it.each<LibraryErrorCode>(['unreachable', 'trouble'])(
  '使っている量を聞けなければ、失敗を返す (%s)',
  async (code) => {
    const library = await opened();
    server.fail('usage', code);
    await expect(library.usage()).rejects.toMatchObject({ code });
    expect((await library.usage()).files.limitCount).toBe(1000);
  },
);

it('名前に HTML を入れても、文字のまま残る', async () => {
  const library = await opened();
  const name = '<img src=x onerror=alert(1)>';
  await add(library, { name });
  await flush(library);
  const { product } = only(await opened(other)) as { product: Product };
  expect(product.documents[0]?.name).toBe(name);
});
