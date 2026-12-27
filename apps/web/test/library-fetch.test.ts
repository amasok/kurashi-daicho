// エージェントが渡した URL の説明書を取ってくる (docs/stage-4.md の 4-5)。製品も取得元も架空のもの
import type { Bytes } from '@torisetsu/crypto';
import {
  addDocument,
  addedByAgent,
  MAX_FILE_BYTES,
  type Product,
  uncheckedItems,
} from '@torisetsu/domain/library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { httpClient } from '../src/contexts/identity/infrastructure/http.ts';
import { type PdfProblem, PdfRefused } from '../src/contexts/library/application/pdf.ts';
import {
  LibraryError,
  type LibraryErrorCode,
  ManualRefused,
} from '../src/contexts/library/application/ports.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { libraryApi, libraryError } from '../src/contexts/library/infrastructure/library-api.ts';
import { manualFailureText, uncheckedText } from '../src/contexts/library/ui/messages.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  newAccount,
  only,
  input,
} from './support/library.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const DOCUMENT = '00000000-0000-4000-8000-0000000000d1';
const URL = 'https://manuals.example.com/kt-1.pdf';
const AT = 1_799_000_000_000;
const KETTLE: Product = addedByAgent(
  {
    format: 1,
    name: '架空のケトル',
    warranties: [],
    documents: [],
    manual: { status: 'found', url: URL, documentId: DOCUMENT },
    editedAt: AT,
  },
  '架空のお手伝いさん',
  AT,
);
const PDF: Bytes = new TextEncoder().encode('%PDF-1.7\n架空の説明書');

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;
let other: FakeDevice;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  other = new FakeDevice(server, ['hanako']);
  await server.write(hanako, ID, 1, JSON.stringify(KETTLE));
  server.sources.set(URL, () => PDF);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const manualsOf = (library: Library) => only(library).product.documents;
const stateOf = (library: Library) => only(library).product.manual;
const refuse = (error: Error) => () => {
  throw error;
};
const busy = refuse(new ManualRefused('unreachable', true));
/** 送り終えて、余ったファイルがない */
const isTidy = () => [...server.files.values()].every(({ product }) => product === ID);

describe('取ってくる', () => {
  it('開くと取ってきて、暗号化して保存する。直した日時は変えず、もう 1 台でも開ける', async () => {
    const library = await device.open(hanako);
    expect(server.fetched).toEqual([URL]);
    const { product } = only(library);
    expect(product).not.toHaveProperty('manual');
    expect(product.editedAt).toBe(AT);
    expect(product.documents).toMatchObject([
      { id: DOCUMENT, type: 'manual', name: '説明書', sourceUrl: URL },
    ]);
    expect(product.documents[0]?.files).toMatchObject([{ type: 'pdf', pages: 3 }]);
    expect(uncheckedItems(product)).toContain('manual');
    expect(uncheckedText(product)).toContain('説明書');
    expect(library.state()).toMatchObject({ unsent: 0, fetchingManual: null, manualProblem: null });
    const chunks = [...server.files.values()].flatMap((file) => [...file.chunks.values()]);
    expect(chunks.map((chunk) => new TextDecoder().decode(chunk)).join()).not.toContain('%PDF');

    const second = await other.open(hanako);
    expect(server.fetched).toHaveLength(1);
    const file = manualsOf(second)[0]?.files[0];
    if (!file) throw new Error('ファイルがない');
    expect(await second.openFile(ID, file)).toEqual({ status: 'opened', bytes: PDF });
  });

  it('覚えない端末でも取ってくる', async () => {
    const guest = new FakeDevice(server, []);
    const library = await guest.open({ ...hanako, remembered: false });
    expect(manualsOf(library)).toHaveLength(1);
    expect(isTidy()).toBe(true);
  });

  it('同じ端末の 2 つのタブでは、1 つだけが取りに行く', async () => {
    const [a, b] = [device.tab(), device.tab()];
    a.open(hanako);
    b.open(hanako);
    await Promise.all([a.sync(), b.sync()]);
    await device.idle();
    expect(server.fetched).toHaveLength(1);
    for (const library of [a, b]) expect(manualsOf(library)).toHaveLength(1);
  });

  it('2 台が同時に取っても書類は 1 つ。後から書くほうは、自分の分を捨てる', async () => {
    const held = server.hold('manual');
    const slow = device.tab();
    slow.open(hanako);
    await slow.sync();
    await held.reached;
    expect(slow.state().fetchingManual).toBe(ID);
    const fast = await other.open(hanako);
    const [first] = manualsOf(fast);
    held.release();
    await device.idle();
    await flush(slow);
    await flush(fast);
    expect(server.fetched).toHaveLength(2);
    for (const library of [slow, fast]) {
      expect(manualsOf(library)).toEqual([first]);
      expect(only(library).waiting).toBeNull();
    }
  });

  it.each<[string, Product]>([
    [
      '人が説明書を足した',
      addDocument(
        KETTLE,
        { id: ID.replace(/1$/, '9'), type: 'manual', name: '撮った説明書', files: [] },
        AT + 1,
      ),
    ],
    ['人が製品を消した', { ...KETTLE, deletedAt: AT + 1 }],
    [
      'エージェントが別の URL にした',
      { ...KETTLE, manual: { status: 'not-found' }, editedAt: AT + 1 },
    ],
  ])('取りに行く間に%sら、取ってきた分は捨てる', async (_, theirs) => {
    const held = server.hold('manual');
    const library = device.tab();
    library.open(hanako);
    await library.sync();
    await held.reached;
    await server.write(hanako, ID, 2, JSON.stringify(theirs));
    held.release();
    await device.idle();
    await flush(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product.documents.some(({ id }) => id === DOCUMENT)).toBe(false);
    expect(product.deletedAt).toBe(theirs.deletedAt);
  });

  it('画面を閉じたら、届いたものを残さない', async () => {
    const held = server.hold('manual');
    const library = device.tab();
    library.open(hanako);
    await library.sync();
    await held.reached;
    library.close();
    held.release();
    await device.idle();
    expect(device.store.files.size).toBe(0);
    expect(server.files.size).toBe(0);
  });

  it('消した製品と、説明書がもうある製品の分は、取りに行かない', async () => {
    const attached = addDocument(
      KETTLE,
      { id: ID.replace(/1$/, '9'), type: 'manual', name: '撮った説明書', files: [] },
      AT,
    );
    await server.write(hanako, ID, 2, JSON.stringify({ ...KETTLE, deletedAt: AT }));
    await server.write(hanako, ID.replace(/1$/, '2'), 1, JSON.stringify(attached));
    await device.open(hanako);
    expect(server.fetched).toEqual([]);
  });
});

describe('取得元の失敗', () => {
  it('待っても変わらない理由なら、すぐに failed にして、もう取りに行かない', async () => {
    server.sources.set(URL, refuse(new ManualRefused('not_pdf', false)));
    const library = await device.open(hanako);
    expect(stateOf(library)).toEqual({
      ...KETTLE.manual,
      status: 'failed',
      reason: 'not_pdf',
    });
    expect(only(library).product.editedAt).toBe(AT);
    await flush(library);
    await other.open(hanako);
    expect(server.fetched).toHaveLength(1);

    // 人が、もう一度と頼む
    server.sources.set(URL, () => PDF);
    expect(await library.retryManual(ID)).toBeNull();
    await device.idle();
    expect(manualsOf(library)).toMatchObject([{ id: DOCUMENT }]);
    expect(await library.retryManual(ID)).toBe('changed');
  });

  it('混んでいるだけなら、1 分と 5 分空けて、3 回まで試す', async () => {
    server.sources.set(URL, busy);
    const library = await device.open(hanako);
    for (const [tries, delay] of [
      [1, 60_000],
      [2, 5 * 60_000],
    ] as const) {
      expect(server.fetched).toHaveLength(tries);
      expect(stateOf(library)?.status).toBe('found');
      expect([...device.timers.values()].map((timer) => timer.delay)).toEqual([delay]);
      // 受け取るたびには試さない
      await flush(library);
      expect(server.fetched).toHaveLength(tries);
      server.time += delay;
      await device.retry();
    }
    expect(server.fetched).toHaveLength(3);
    expect(stateOf(library)).toMatchObject({ status: 'failed', reason: 'unreachable' });
  });

  it('1 つの取得元が混んでいても、ほかの製品の分は取ってくる', async () => {
    const second = 'https://manuals.example.com/nb-1.pdf';
    const id = ID.replace(/1$/, '2');
    const manual = { ...KETTLE.manual, status: 'found', url: second, documentId: id };
    await server.write(hanako, id, 1, JSON.stringify({ ...KETTLE, manual }));
    server.sources.set(URL, busy);
    server.sources.set(second, () => PDF);
    const library = await device.open(hanako);
    const found = library.state().entries.find((entry) => entry.id === id);
    expect(found?.product.documents).toHaveLength(1);
  });

  it.each<[PdfProblem, string]>([
    ['password', 'password'],
    ['broken', 'broken'],
  ])('開けない PDF は保存しない: %s', async (problem, reason) => {
    const library = device.tab({
      pdf: { countPages: () => Promise.reject(new PdfRefused(problem)) },
    });
    library.open(hanako);
    await library.sync();
    await device.idle();
    expect(stateOf(library)).toMatchObject({ status: 'failed', reason });
    expect(server.files.size).toBe(0);
    expect(manualFailureText(reason)).not.toBe('');
  });

  it.each<[string, Bytes, string]>([
    ['先頭が違う', new TextEncoder().encode('<html>%PDF-'), 'not_pdf'],
    ['大きすぎる', new Uint8Array(MAX_FILE_BYTES + 1), 'too_large'],
  ])('サーバーを信じず、端末でも確かめる: %s', async (_, bytes, reason) => {
    server.sources.set(URL, () => bytes);
    const library = await device.open(hanako);
    expect(stateOf(library)).toMatchObject({ status: 'failed', reason });
    expect(server.files.size).toBe(0);
  });

  it('途中で切れたものは保存せず、取得元の失敗に数える', async () => {
    server.sources.set(URL, () => null);
    const library = await device.open(hanako);
    expect(stateOf(library)?.status).toBe('found');
    expect(library.state().manualProblem).toBeNull();
    expect(server.files.size).toBe(0);
    expect(device.timers.size).toBe(1);
  });
});

describe('自分の側の失敗', () => {
  it.each<[LibraryErrorCode, number | null]>([
    ['unreachable', 60_000],
    ['too-many-requests', 60_000],
    ['trouble', 60_000],
    ['daily-limit', 60 * 60_000],
    ['unauthenticated', null],
    ['read-only', null],
    ['closed', null],
  ])('%s では failed にせず、試した回数にも数えない', async (code, delay) => {
    // 数えていれば、あと 1 回で failed になる
    for (let tries = 0; tries < 4; tries += 1) server.fail('manual', code);
    const library = await device.open(hanako);
    expect(library.state().manualProblem).toBe(code);
    expect([...device.timers.values()].map((timer) => timer.delay)).toEqual(
      delay === null ? [] : [delay],
    );
    // 間を空けている間は、受け取っても試さない
    await library.sync({ fresh: true });
    await device.idle();
    expect(server.fetched).toEqual([]);
    for (let tries = 0; tries < 3; tries += 1) {
      await library.sync({ fresh: true, resend: true });
      await device.idle();
      expect(stateOf(library)?.status).toBe('found');
    }
    // つながり直すと、取ってくる
    await library.sync({ fresh: true, resend: true });
    await device.idle();
    expect(manualsOf(library)).toHaveLength(1);
    expect(library.state().manualProblem).toBeNull();
    expect(device.lostSessions).toHaveLength(code === 'unauthenticated' ? 4 : 0);
  });

  it('続けて失敗するほど、間を長くする', async () => {
    const library = device.tab();
    for (let tries = 0; tries < 4; tries += 1) server.fail('manual', 'trouble');
    library.open(hanako);
    await library.sync();
    await device.idle();
    for (const delay of [60_000, 5 * 60_000, 60 * 60_000, 60 * 60_000]) {
      expect([...device.timers.values()].map((timer) => timer.delay)).toEqual([delay]);
      server.time += delay;
      await device.retry();
    }
    expect(manualsOf(library)).toHaveLength(1);
  });

  it('置ける量がなければ、取りに行かずに知らせる。取った後に分かっても、found のまま', async () => {
    const full = { usedBytes: 9, limitBytes: 9, count: 1, limitCount: 9 };
    const library = device.tab({
      api: { ...server.api, usage: () => Promise.resolve({ files: full }) },
    });
    library.open(hanako);
    await library.sync();
    await device.idle();
    expect(server.fetched).toEqual([]);
    expect(library.state().manualProblem).toBe('file-storage-full');
    expect(stateOf(library)?.status).toBe('found');

    server.fail('registerFile', 'file-storage-full');
    const second = await other.open(hanako);
    expect(second.state().manualProblem).toBe('file-storage-full');
    expect(stateOf(second)?.status).toBe('found');
    expect(only(second).waiting).toBeNull();
    expect(other.store.files.size).toBe(0);
  });

  it('途中で切れたのが自分の電波なら、取得元の失敗に数えない', async () => {
    server.sources.set(URL, () => {
      server.offline = true;
      return null;
    });
    const library = await device.open(hanako);
    expect(library.state().manualProblem).toBe('unreachable');
    expect(stateOf(library)?.status).toBe('found');
  });

  it('PDF を確かめる部屋を用意できなければ、待つ', async () => {
    const library = device.tab({
      pdf: { countPages: () => Promise.reject(new PdfRefused('unavailable')) },
    });
    library.open(hanako);
    await library.sync();
    await device.idle();
    expect(stateOf(library)?.status).toBe('found');
    expect(library.state().manualProblem).toBe('trouble');
  });
});

describe('取り直しの予約', () => {
  const SECOND = ID.replace(/1$/, '2');
  const OTHER = 'https://manuals.example.com/nb-1.pdf';
  const addSecond = () => {
    const manual = { status: 'found', url: OTHER, documentId: SECOND };
    return server.write(hanako, SECOND, 1, JSON.stringify({ ...KETTLE, manual }));
  };
  const documentsOf = (library: Library, id: string) =>
    library.state().entries.find((entry) => entry.id === id)?.product.documents.length;

  it('ほかの製品を取りに行く間に時刻を過ぎても、予約を落とさない', async () => {
    await addSecond();
    const slow = () => {
      server.time += 70_000;
      return busy();
    };
    server.sources.set(URL, slow);
    server.sources.set(OTHER, slow);
    const library = await device.open(hanako);
    expect(server.fetched).toHaveLength(2);
    for (let round = 0; round < 6 && device.timers.size > 0; round += 1) {
      server.time += 5 * 60_000;
      await device.retry();
    }
    expect(server.fetched).toHaveLength(6);
    for (const { product } of library.state().entries)
      expect(product.manual?.status).toBe('failed');
  });

  it('待つ間に時計が少し戻っても、必ず試す', async () => {
    server.fail('manual', 'trouble');
    const library = await device.open(hanako);
    server.time += 60_000 - 1;
    await device.retry();
    expect(manualsOf(library)).toHaveLength(1);
  });

  it('取った後に容量で断られたら、残りが増えるまで取り直さず、小さいほうへ進む', async () => {
    await addSecond();
    server.sources.set(OTHER, () => PDF);
    let usedBytes = 100;
    const library = device.tab({
      api: {
        ...server.api,
        usage: () =>
          Promise.resolve({
            files: { usedBytes, limitBytes: 1_000_000, count: 1, limitCount: 1000 },
          }),
      },
    });
    server.fail('registerFile', 'file-storage-full');
    library.open(hanako);
    await library.sync();
    await device.idle();
    expect(server.fetched).toEqual([URL, OTHER]);
    expect(documentsOf(library, SECOND)).toBe(1);
    expect(library.state().manualProblem).toBe('file-storage-full');
    for (let round = 0; round < 3; round += 1) {
      server.time += 60 * 60_000;
      await device.retry();
      await library.sync({ fresh: true, resend: true });
      await device.idle();
    }
    expect(server.fetched).toHaveLength(2);
    usedBytes = 0;
    await library.sync({ fresh: true, resend: true });
    await device.idle();
    expect(documentsOf(library, ID)).toBe(1);
  });

  it('新しいファイルを止めている間は、間を倍ずつ空け、つながり直しても取り直さない', async () => {
    const paused = () => Promise.reject(new LibraryError('uploads-paused'));
    const library = device.tab({ api: { ...server.api, registerFile: paused } });
    library.open(hanako);
    await library.sync();
    await device.idle();
    for (let hour = 0; hour < 24; hour += 1) {
      await library.sync({ fresh: true, resend: true });
      await device.idle();
      server.time += 60 * 60_000;
      await device.retry();
    }
    // 0・1・3・7・15 時間後
    expect(server.fetched).toHaveLength(5);
    expect(stateOf(library)?.status).toBe('found');
  });

  it('説明書のリンクがもうあれば、取りに行かない', async () => {
    const links = [{ id: SECOND, type: 'manual', name: '説明書', url: OTHER }];
    await server.write(hanako, ID, 2, JSON.stringify({ ...KETTLE, links }));
    await device.open(hanako);
    expect(server.fetched).toEqual([]);
  });
});

it('待っている間に人がほかを直しても、説明書は消えない', async () => {
  for (let tries = 0; tries < 5; tries += 1) server.fail('manual', 'daily-limit');
  const library = await device.open(hanako);
  await library.edit(ID).save(input({ name: '新しい名前' }));
  await flush(library);
  expect(stateOf(library)).toEqual(KETTLE.manual);
});

describe('サーバーとのやりとり', () => {
  const signal = new AbortController().signal;
  const api = () =>
    libraryApi(httpClient(libraryError), { encode: () => '', decode: () => new Uint8Array() });
  const answer = (body: BodyInit | null, init: ResponseInit = {}) => {
    const fetching = vi.fn(() => Promise.resolve(new Response(body, init)));
    vi.stubGlobal('fetch', fetching);
    return fetching;
  };
  const headers = (length: number) => ({
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(length),
  });

  it('URL は本文だけに入れる', async () => {
    const fetching = answer(PDF, { headers: headers(PDF.length) });
    expect(await api().manual(URL, signal)).toEqual(PDF);
    expect(fetching.mock.calls[0]).toMatchObject([
      '/api/library/manuals',
      { method: 'POST', body: JSON.stringify({ url: URL }) },
    ]);
  });

  it.each([PDF.length + 1, PDF.length - 1])(
    '長さが違えば、途中で切れたとみなす',
    async (length) => {
      answer(PDF, { headers: headers(length) });
      expect(await api().manual(URL, signal)).toBeNull();
    },
  );

  it('流れが途中で切れたら null', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        controller.error(new Error('切れた'));
      },
    });
    answer(body, { headers: headers(100) });
    expect(await api().manual(URL, signal)).toBeNull();
  });

  it('取得元の理由と、自分の側の理由を分ける', async () => {
    const refusal = { error: 'manual_refused', reason: 'too_large', retryable: false };
    answer(JSON.stringify(refusal), { status: 422 });
    await expect(api().manual(URL, signal)).rejects.toEqual(new ManualRefused('too_large', false));
    answer(JSON.stringify({ error: 'daily_limit_reached' }), { status: 429 });
    await expect(api().manual(URL, signal)).rejects.toEqual(new LibraryError('daily-limit'));
    // API の代わりに返った画面や、大きすぎるもの
    answer('<html>', { headers: { 'Content-Type': 'text/html' } });
    await expect(api().manual(URL, signal)).rejects.toEqual(new LibraryError('trouble'));
    answer(PDF, { headers: headers(MAX_FILE_BYTES + 1) });
    await expect(api().manual(URL, signal)).rejects.toEqual(new LibraryError('trouble'));
  });
});
