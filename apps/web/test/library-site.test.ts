// 公式サイトの URL と、その画像を写真にすること (docs/stage-4.md の「公式サイトの画像」)。どれも架空のもの
import {
  addDocument,
  addedByAgent,
  pictureOf,
  type Product,
  removeDocument,
  settled,
} from '@torisetsu/domain/library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { httpClient } from '../src/contexts/identity/infrastructure/http.ts';
import {
  LONG_SIDE,
  PhotoError,
  type PhotoPort,
  type PhotoProblem,
} from '../src/contexts/library/application/photo.ts';
import {
  ImageRefused,
  LibraryError,
  type LibraryErrorCode,
  ManualRefused,
} from '../src/contexts/library/application/ports.ts';
import {
  applyInput,
  firstMistake,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { libraryApi, libraryError } from '../src/contexts/library/infrastructure/library-api.ts';
import { siteImageText } from '../src/contexts/library/ui/photo-messages.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
} from './support/library.ts';
import { jpeg, png } from './support/photos.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const DOCUMENT = '00000000-0000-4000-8000-0000000000d1';
const TAKEN = '00000000-0000-4000-8000-0000000000d2';
const SITE = 'https://www.example.com/products/kt-1/';
const [FIRST, SECOND, THIRD] = ['a', 'b', 'c'].map((name) => `https://www.example.com/${name}.png`);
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
const MADE = jpeg(800, 600);
const SMALL = jpeg(128, 96);

/** 元の画像と違うものを返し、作り直したことを確かめられるようにする */
const photos = { render: vi.fn<PhotoPort['render']>(), thumbnail: vi.fn<PhotoPort['thumbnail']>() };
let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;
let other: FakeDevice;

beforeEach(async () => {
  photos.render.mockReset().mockResolvedValue(MADE);
  photos.thumbnail.mockReset().mockResolvedValue(SMALL);
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  [device, other] = [0, 1].map(() => {
    const made = new FakeDevice(server, ['hanako']);
    made.photos = photos;
    return made;
  }) as [FakeDevice, FakeDevice];
  await write(1, KETTLE);
  server.sites.set(SITE, () => [FIRST, SECOND, THIRD] as string[]);
  for (const url of [FIRST, SECOND, THIRD]) server.sources.set(url ?? '', () => png(10, 10));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const write = (version: number, product: Product, id = ID) =>
  server.write(hanako, id, version, JSON.stringify(product));
const refuse = (error: Error) => () => {
  throw error;
};
const isTidy = () => [...server.files.values()].every(({ product }) => product === ID);
const photo = (id: string) => ({ id, type: 'other' as const, name: '製品の写真', files: [] });

describe('端末が、エージェントの渡した公式サイトから取ってくる', () => {
  it('作り直した写真だけを、暗号化して保存する。直した日時は変えず、もう 1 台では取りに行かない', async () => {
    const library = await device.open(hanako);
    expect(server.fetched).toEqual([SITE, FIRST]);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product).not.toHaveProperty('sitePicture');
    expect(product.editedAt).toBe(AT);
    expect(product.documents).toMatchObject([
      { id: DOCUMENT, type: 'other', name: '製品の写真', sourceUrl: SITE },
    ]);
    expect(pictureOf(product)?.documentId).toBe(DOCUMENT);
    expect(photos.render).toHaveBeenCalledWith(expect.any(Blob), expect.anything(), LONG_SIDE);
    const file = product.documents[0]?.files[0];
    if (!file) throw new Error('ファイルがない');
    expect(file).toMatchObject({ type: 'jpeg', pages: 1, size: MADE.length });

    const second = await other.open(hanako);
    expect(server.fetched).toHaveLength(2);
    expect(await second.openFile(ID, file)).toEqual({ status: 'opened', bytes: MADE });
    expect(isTidy()).toBe(true);
  });

  it('説明書も待っていれば、両方を取ってくる。説明書の失敗は、写真を止めない', async () => {
    const manual = {
      status: 'found',
      url: 'https://manuals.example.com/a.pdf',
      documentId: TAKEN,
    };
    server.sources.set(manual.url, refuse(new ManualRefused('not_pdf', false)));
    await write(2, { ...KETTLE, manual });
    const { product } = only(await device.open(hanako));
    expect(product.manual).toMatchObject({ status: 'failed' });
    expect(pictureOf(product)?.documentId).toBe(DOCUMENT);
  });

  it('同じ端末の 2 つのタブでは、1 つだけが取りに行く', async () => {
    const tabs = [device.tab(), device.tab()];
    for (const tab of tabs) tab.open(hanako);
    await Promise.all(tabs.map((tab) => tab.sync()));
    await device.idle();
    expect(server.fetched).toHaveLength(2);
    for (const tab of tabs) expect(only(tab).product.documents).toHaveLength(1);
  });

  /** 画像を取りに行っている途中で止める */
  async function midway() {
    const held = server.hold('siteImage');
    const library = device.tab();
    library.open(hanako);
    await library.sync();
    await held.reached;
    return { library, held };
  }

  it('2 台が同時に取っても、写真は 1 つ', async () => {
    const { library: slow, held } = await midway();
    const fast = await other.open(hanako);
    held.release();
    await device.idle();
    await flush(slow);
    await flush(fast);
    for (const library of [slow, fast]) {
      expect(only(library).waiting).toBeNull();
      expect(only(library).product.documents).toHaveLength(1);
      expect(only(library).product).toEqual(only(fast).product);
    }
  });

  const taken = addDocument(KETTLE, photo(TAKEN), AT + 1, 'dGFrZW4');
  it.each<[string, Product]>([
    ['人が写真を付けた', taken],
    ['人が写真を付けて消した', removeDocument(taken, TAKEN, AT + 2)],
    ['人が製品を消した', { ...KETTLE, deletedAt: AT + 1 }],
    ['公式サイトが変わった', settled({ ...KETTLE, siteUrl: 'https://www.example.org/' })],
  ])('取りに行く間に%sら、聞かずに、取ってきた分を捨てる', async (_, theirs) => {
    const { library, held } = await midway();
    await write(2, theirs);
    held.release();
    await device.idle();
    await flush(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product.documents.some(({ id }) => id === DOCUMENT)).toBe(false);
    expect(product.picture).toEqual(theirs.picture);
    expect(product.deletedAt).toBe(theirs.deletedAt);
  });

  it('同じ端末で人が先に写真を付けたら、それを残す', async () => {
    const { library, held } = await midway();
    const added = { type: 'other' as const, name: '製品の写真', pages: [jpeg()], thumbnail: SMALL };
    expect(await library.addDocument(ID, added)).toBeNull();
    held.release();
    await device.idle();
    await flush(library);
    const { product } = only(library);
    expect(product.documents).toHaveLength(1);
    expect(product.documents[0]).not.toHaveProperty('sourceUrl');
  });

  it('写真のある製品と、消した製品の分は、取りに行かない', async () => {
    await write(2, { ...taken, sitePicture: KETTLE.sitePicture as never });
    await write(1, { ...KETTLE, deletedAt: AT }, ID.replace(/1$/, '2'));
    await device.open(hanako);
    expect(server.fetched).toEqual([]);
  });
});

describe('取れないとき', () => {
  it('はじめの画像がだめなら、次を 1 つだけ試す', async () => {
    server.sources.set(FIRST ?? '', refuse(new ImageRefused('not_image', false)));
    expect(pictureOf(only(await device.open(hanako)).product)).toBeDefined();
    expect(server.fetched).toEqual([SITE, FIRST, SECOND]);
  });

  it.each<[string, () => void, string, number]>([
    [
      '画像がない',
      () => server.sites.set(SITE, refuse(new ImageRefused('no_image', false))),
      'no_image',
      1,
    ],
    [
      '画像がどれも大きい',
      () => {
        for (const url of server.sources.keys()) {
          server.sources.set(url, refuse(new ImageRefused('too_large', false)));
        }
      },
      'too_large',
      3,
    ],
    ['開けない', () => photos.render.mockRejectedValue(new PhotoError('broken')), 'broken', 3],
    [
      '画素が多すぎる',
      () => photos.render.mockRejectedValue(new PhotoError('too-large')),
      'too_large',
      3,
    ],
  ])('%s なら、静かに failed にして、もう行かない', async (_, prepare, reason, times) => {
    prepare();
    const library = await device.open(hanako);
    const { product } = only(library);
    expect(product.sitePicture).toEqual({ ...KETTLE.sitePicture, status: 'failed', reason });
    expect(product.editedAt).toBe(AT);
    expect(library.state().manualProblem).toBeNull();
    await flush(library);
    await other.open(hanako);
    expect(server.fetched).toHaveLength(times);
    expect(server.files.size).toBe(0);
  });

  it('混んでいるだけなら、間を空けて 3 回まで試す', async () => {
    server.sites.set(SITE, refuse(new ImageRefused('unreachable', true)));
    const library = await device.open(hanako);
    for (const delay of [60_000, 5 * 60_000]) {
      expect(only(library).product.sitePicture?.status).toBe('found');
      expect([...device.timers.values()].map((timer) => timer.delay)).toEqual([delay]);
      server.time += delay;
      await device.retry();
    }
    expect(only(library).product.sitePicture?.status).toBe('failed');
    expect(server.fetched).toHaveLength(3);
  });

  it.each<[string, () => void]>([
    ['つながらない', () => server.sites.set(SITE, refuse(new ImageRefused('unreachable', true)))],
    ['ページを読めない', () => server.sites.set(SITE, refuse(new LibraryError('trouble')))],
    [
      '画像を読めない',
      () => {
        server.sites.set(SITE, () => [FIRST ?? '']);
        server.sources.set(FIRST ?? '', refuse(new LibraryError('trouble')));
      },
    ],
  ])('%s とき、開き直しても回数を数え続け、3 回でやめる', async (_, prepare) => {
    prepare();
    const states = [];
    // 開くたびに、端末のメモリは空から始まる
    for (let opened = 0; opened < 3; opened += 1) {
      const library = await new FakeDevice(server, ['hanako']).open(hanako);
      await flush(library);
      const { product } = only(library);
      states.push([product.sitePicture?.status, product.sitePicture?.tries]);
      expect(product.editedAt).toBe(AT);
    }
    expect(states).toEqual([
      ['found', 1],
      ['found', 2],
      ['failed', 2],
    ]);
    const { length } = server.fetched;
    await other.open(hanako);
    expect(server.fetched).toHaveLength(length);
  });

  it.each<[LibraryErrorCode, number | null]>([
    ['unreachable', 60_000],
    ['daily-limit', 60 * 60_000],
    ['unauthenticated', null],
  ])('自分の側の %s では failed にせず、黙って待つ', async (code, delay) => {
    for (let tries = 0; tries < 4; tries += 1) server.fail('siteImages', code);
    const library = await device.open(hanako);
    for (let tries = 0; tries < 3; tries += 1) {
      await library.sync({ fresh: true, resend: true });
      await device.idle();
    }
    expect(only(library).product.sitePicture).toEqual(KETTLE.sitePicture);
    expect(library.state().manualProblem).toBeNull();
    expect(device.timers.size).toBe(delay === null ? 0 : 1);
    expect(device.lostSessions).toHaveLength(code === 'unauthenticated' ? 4 : 0);
    await library.sync({ fresh: true, resend: true });
    await device.idle();
    expect(pictureOf(only(library).product)).toBeDefined();
  });

  it('容量が足りなければ、取りに行かずに待つ', async () => {
    const full = { usedBytes: 9, limitBytes: 9, count: 1, limitCount: 9 };
    const library = device.tab({
      api: { ...server.api, usage: () => Promise.resolve({ files: full }) },
    });
    library.open(hanako);
    await library.sync();
    await device.idle();
    expect(server.fetched).toEqual([]);
    expect(only(library).product.sitePicture?.status).toBe('found');
  });

  it('サーバーが読めないページがあっても、ほかの製品の分は取ってくる', async () => {
    const [id, url] = [ID.replace(/1$/, '2'), 'https://www.example.org/'];
    server.sites.set(url, () => [SECOND ?? '']);
    server.fail('siteImages', 'trouble');
    await write(
      1,
      { ...KETTLE, siteUrl: url, sitePicture: { status: 'found', url, documentId: TAKEN } },
      id,
    );
    const { entries } = (await device.open(hanako)).state();
    expect(entries.find((entry) => entry.id === ID)?.product.sitePicture?.status).toBe('found');
    expect(entries.find((entry) => entry.id === id)?.product.documents).toHaveLength(1);
  });
});

describe('人が候補を見る', () => {
  const signal = new AbortController().signal;
  const open = async (): Promise<ReturnType<Library['siteImages']>> => {
    await write(2, { ...KETTLE, sitePicture: undefined } as never);
    return (await device.open(hanako)).siteImages(SITE);
  };
  const same = (image: Blob) => Promise.resolve(image);

  it('順に見せ、1 度取ったものは取り直さない。保存もしない', async () => {
    const images = await open();
    for (const [index, shown] of [0, 1, 2, 0, 1].entries()) {
      expect(await images.take(index, same, signal)).toMatchObject({
        status: 'found',
        index: shown,
        count: 3,
      });
    }
    expect(server.fetched).toEqual([SITE, FIRST, SECOND, THIRD]);
    expect(server.files.size).toBe(0);
  });

  it('使えない候補は飛ばして、数から外す', async () => {
    const images = await open();
    server.sources.set(FIRST ?? '', refuse(new ImageRefused('not_image', false)));
    const make = vi
      .fn<(image: Blob) => Promise<string>>()
      .mockRejectedValueOnce(new PhotoError('unsupported'))
      .mockResolvedValue('できた');
    expect(await images.take(0, make, signal)).toEqual({
      status: 'found',
      made: 'できた',
      index: 0,
      count: 1,
    });
  });

  it('どれも使えなければ、はじめの理由を返す。もう一度押すと、探し直す', async () => {
    const images = await open();
    for (const url of [FIRST, SECOND, THIRD]) {
      server.sources.set(url ?? '', refuse(new ImageRefused('too_large', false)));
    }
    expect(await images.take(0, same, signal)).toEqual({
      status: 'failed',
      problem: { source: 'too_large' },
    });
    server.sites.set(SITE, refuse(new ImageRefused('no_image', false)));
    expect(await images.take(0, same, signal)).toEqual({
      status: 'failed',
      problem: { source: 'no_image' },
    });
  });

  it('自分の側の失敗では候補を残す。ログインが切れていれば知らせる', async () => {
    const images = await open();
    server.fail('siteImage', 'daily-limit');
    const limited = await images.take(0, same, signal);
    expect(limited).toEqual({ status: 'failed', problem: { code: 'daily-limit' } });
    expect(await images.take(0, same, signal)).toMatchObject({ status: 'found', count: 3 });
    server.fail('siteImage', 'unauthenticated');
    await images.take(1, same, signal);
    expect(device.lostSessions).toHaveLength(1);
  });

  it('自動で取るのに失敗した後でも、人が頼めば取れて、写真にできる', async () => {
    server.sites.set(SITE, refuse(new ImageRefused('no_image', false)));
    const library = await device.open(hanako);
    expect(only(library).product.sitePicture?.status).toBe('failed');
    server.sites.set(SITE, () => [FIRST ?? '']);
    expect(await library.siteImages(SITE).take(0, same, signal)).toMatchObject({ status: 'found' });
    const added = { type: 'other' as const, name: '製品の写真', pages: [MADE], thumbnail: SMALL };
    expect(await library.addDocument(ID, added)).toBeNull();
    const { product } = only(library);
    expect(pictureOf(product)).toBeDefined();
    expect(product).not.toHaveProperty('sitePicture');
  });

  it('理由ごとに、次にできることを伝える', () => {
    const reasons = [
      { source: 'no_image' },
      { source: 'unreachable' },
      { photo: 'broken' satisfies PhotoProblem },
      { code: 'daily-limit' },
      { code: 'unreachable' },
    ] as const;
    const texts = reasons.map(siteImageText);
    expect(new Set(texts).size).toBe(texts.length);
    for (const shown of texts) expect(shown).toContain('写真を撮るか、選んでください');
  });
});

describe('入力と書き出し', () => {
  it('リンクと同じ決まりで受け付け、空にすれば消える', () => {
    const entered = input({ siteUrl: ' HTTPS://WWW.Example.com/a b ' });
    const product = applyInput(null, entered, AT);
    expect(product?.siteUrl).toBe('https://www.example.com/a%20b');
    expect(toInput(product).siteUrl).toBe('https://www.example.com/a%20b');
    expect(firstMistake(entered)).toBeNull();
    expect(applyInput(product, input({ siteUrl: ' ' }), AT)).not.toHaveProperty('siteUrl');
    for (const siteUrl of ['http://example.com/', 'example.com', 'https://a:b@example.com/']) {
      expect(firstMistake(input({ siteUrl }))).toEqual({ item: 'siteUrl' });
      expect(applyInput(null, input({ siteUrl }), AT)).toBeNull();
    }
  });

  it('公式サイトを替えたら、前のサイトの画像は待たない。ほかを直しただけなら待つ', () => {
    const start = toInput(KETTLE);
    expect(applyInput(KETTLE, { ...start, note: 'メモ' }, AT)?.sitePicture).toBeDefined();
    const moved = applyInput(KETTLE, { ...start, siteUrl: 'https://www.example.org/' }, AT);
    expect(moved).not.toHaveProperty('sitePicture');
  });

  it('JSON と表の両方に書き出す', async () => {
    server.sites.set(SITE, refuse(new ImageRefused('no_image', false)));
    const library = await device.open(hanako);
    const { csv, json: exported } = await exportedBy(library.exportAll());
    const json = JSON.parse(exported) as { products: Product[] };
    expect(json.products[0]?.siteUrl).toBe(SITE);
    expect(csv).toContain('"公式サイト"');
    expect(csv).toContain(`"${SITE}"`);
  });
});

describe('サーバーとのやりとり', () => {
  const api = () =>
    libraryApi(httpClient(libraryError), {
      encode: () => '',
      decode: () => new Uint8Array(0),
    });
  const answer = (body: unknown, status = 200) => {
    const fetch = vi.fn(() => Promise.resolve(Response.json(body, { status })));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };

  it('候補を受け取り、決まった形でなければ使わない', async () => {
    const fetch = answer({ images: [FIRST] });
    expect(await api().siteImages(SITE)).toEqual([FIRST]);
    expect(fetch).toHaveBeenCalledWith(
      '/api/library/site-images',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ url: SITE }) }),
    );
    for (const body of [{ images: [] }, { images: [1] }, { images: [FIRST], title: 'x' }, []]) {
      answer(body);
      await expect(api().siteImages(SITE)).rejects.toBeInstanceOf(LibraryError);
    }
  });

  it('断られた理由を受け取る', async () => {
    answer({ error: 'image_refused', reason: 'too_large', retryable: false }, 422);
    await expect(api().siteImage(FIRST ?? '', new AbortController().signal)).rejects.toMatchObject({
      name: 'ImageRefused',
      reason: 'too_large',
      retryable: false,
    });
  });
});
