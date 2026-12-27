// 説明書を取ってくる間の割り込みと、失敗の重なり。製品も取得元も架空のもの
import type { Bytes } from '@torisetsu/crypto';
import { addedByAgent, markChecked, type Product, uncheckedItems } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import { LibraryError, ManualRefused } from '../src/contexts/library/application/ports.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
} from './support/library.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const DOCUMENT = '00000000-0000-4000-8000-0000000000d1';
const URL = 'https://manuals.example.com/kt-1.pdf';
const NEXT_URL = 'https://manuals.example.com/kt-1-v2.pdf';
const NEXT_DOCUMENT = '00000000-0000-4000-8000-0000000000d2';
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
  server.sources.set(NEXT_URL, () => PDF);
});

/** 取りに行っている途中で止める */
async function holding(on = device) {
  const held = server.hold('manual');
  const library = on.tab();
  library.open(hanako);
  await library.sync();
  await held.reached;
  return { library, release: held.release };
}

async function settle(library: Library, on = device) {
  await on.idle();
  await flush(library);
  await on.idle();
}

/** 製品に付いたファイルは、書類が指すものだけ。付かなかったものは、サーバーが 1 日で消す */
function expectNoStrays(library: Library) {
  const used = library
    .state()
    .entries.flatMap(({ product }) => product.documents)
    .flatMap(({ files }) => files.map(({ id }) => id));
  const attached = [...server.files].flatMap(([id, { product }]) => (product === null ? [] : [id]));
  expect(attached.sort()).toEqual(used.sort());
}

describe('取りに行く間の、この端末の操作', () => {
  it('オフラインで名前を直しても、直した内容と説明書の両方が残る', async () => {
    const { library, release } = await holding();
    server.offline = true;
    expect(await library.edit(ID).save(input({ name: '台所のケトル' }))).toMatchObject({});
    release();
    await device.idle();
    server.offline = false;
    await library.sync({ fresh: true, resend: true });
    await settle(library);
    const second = await other.open(hanako);
    for (const seen of [library, second]) {
      const { product, waiting } = only(seen);
      expect(waiting).toBeNull();
      expect(product.name).toBe('台所のケトル');
      expect(product.documents.map(({ id }) => id)).toEqual([DOCUMENT]);
      expect(product).not.toHaveProperty('manual');
    }
    expectNoStrays(library);
  });

  it('消すと書類は付かず、戻すと、もう一度取ってきて 1 つになる', async () => {
    const { library, release } = await holding();
    expect(await library.remove(only(library))).toBeNull();
    release();
    await settle(library);
    expect(only(library).product.documents).toEqual([]);
    expect(only(library).product.manual).toEqual(KETTLE.manual);
    expectNoStrays(library);

    expect(await library.restore(only(library))).toBeNull();
    await settle(library);
    await library.sync({ fresh: true, resend: true });
    await settle(library);
    expect(only(library).product.documents.map(({ id }) => id)).toEqual([DOCUMENT]);
    expectNoStrays(library);
  });
});

describe('取りに行く間の、ほかの端末の操作', () => {
  it('「合っています」は「まだ」に戻らず、説明書も付く', async () => {
    const { library, release } = await holding();
    await server.write(hanako, ID, 2, JSON.stringify(markChecked(KETTLE)));
    release();
    await settle(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product.documents.map(({ id }) => id)).toEqual([DOCUMENT]);
    expect(uncheckedItems(product)).toEqual([]);
  });

  it('別の URL に差し替えられたら、古い分を捨てて、新しいほうを取ってくる', async () => {
    const { library, release } = await holding();
    const manual = { status: 'found', url: NEXT_URL, documentId: NEXT_DOCUMENT };
    await server.write(hanako, ID, 2, JSON.stringify({ ...KETTLE, manual }));
    release();
    await settle(library);
    await library.sync({ fresh: true, resend: true });
    await settle(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(server.fetched).toEqual([URL, NEXT_URL]);
    expect(product.documents).toMatchObject([{ id: NEXT_DOCUMENT, sourceUrl: NEXT_URL }]);
    expectNoStrays(library);
  });

  it('前の時点に戻されても、書類は 1 つまで', async () => {
    const before = new Map(server.products);
    const { library, release } = await holding();
    server.rollBack(before);
    release();
    await settle(library);
    await library.sync({ fresh: true, resend: true });
    await settle(library);
    const ids = only(library).product.documents.map(({ id }) => id);
    expect(ids.length).toBeLessThanOrEqual(1);
    expect(only(library).product.editedAt).toBe(AT);
  });
});

describe('送れないうちに、ほかで決まった', () => {
  /** 取ってきたが、記録を送れずに端末に残っている */
  async function fetchedButUnsent() {
    server.fail('put');
    const library = await device.open(hanako);
    expect(only(library).product.documents.map(({ id }) => id)).toEqual([DOCUMENT]);
    expect(only(library).waiting).not.toBeNull();
    return library;
  }
  const reconnect = async (library: Library) => {
    await library.sync({ fresh: true, resend: true });
    await settle(library);
  };

  it('別の端末が先に取ってきていたら、聞かずに 1 つになる', async () => {
    const library = await fetchedButUnsent();
    const second = await other.open(hanako);
    await flush(second);
    await reconnect(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product.documents).toEqual(only(second).product.documents);
    expectNoStrays(library);
  });

  it('この端末で消した製品を、別の端末が取ってきていても、戻すかを聞かない', async () => {
    server.fail('manual', 'daily-limit');
    const library = await device.open(hanako);
    server.fail('put');
    expect(await library.remove(only(library))).toBeNull();
    await device.idle();
    await flush(await other.open(hanako));
    await reconnect(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product.deletedAt).toBeDefined();
  });

  it('送れていない編集があっても、説明書は取ってくる', async () => {
    server.fail('manual', 'trouble');
    const library = await device.open(hanako);
    for (let tries = 0; tries < 5; tries += 1) server.fail('put');
    await library.edit(ID).save(input({ name: '台所のケトル' }));
    await device.idle();
    server.time += 60_000;
    await device.retry();
    expect(only(library).product.documents.map(({ id }) => id)).toEqual([DOCUMENT]);
    expect(only(library).product.name).toBe('台所のケトル');
  });

  it('別の端末が製品を消していたら、戻すかを聞かずに消える', async () => {
    const library = await fetchedButUnsent();
    await server.write(hanako, ID, 2, JSON.stringify({ ...KETTLE, deletedAt: AT + 1 }));
    await reconnect(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product.deletedAt).toBe(AT + 1);
    expect(product.documents).toEqual([]);
  });

  it('取ってこられなかった印は、別の端末の書類に負ける', async () => {
    server.sources.set(URL, () => {
      throw new ManualRefused('not_pdf', false);
    });
    server.fail('put');
    const library = await device.open(hanako);
    expect(only(library).product.manual?.status).toBe('failed');
    server.sources.set(URL, () => PDF);
    const second = await other.open(hanako);
    await flush(second);
    await reconnect(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product.documents.map(({ id }) => id)).toEqual([DOCUMENT]);
    expect(product).not.toHaveProperty('manual');
  });

  it('送った応答だけが届かなくても、2 つにならず、取り直さない', async () => {
    server.lose('put');
    const library = await device.open(hanako);
    await reconnect(library);
    expect(only(library).product.documents).toHaveLength(1);
    expect(only(library).waiting).toBeNull();
    expect(server.fetched).toHaveLength(1);
    expectNoStrays(library);
  });
});

describe('端末に書けない・閉じる・別の人', () => {
  it('端末の空きがないときは failed にせず、ファイルも残さず、つながり直すと取ってくる', async () => {
    const { library, release } = await holding();
    device.store.full = true;
    release();
    await device.idle();
    expect(library.state().manualProblem).toBe('not-kept');
    expect(only(library).product.manual).toEqual(KETTLE.manual);
    expect(server.files.size).toBe(0);
    device.store.full = false;
    await library.sync({ fresh: true, resend: true });
    await settle(library);
    expect(only(library).product.documents).toHaveLength(1);
    expectNoStrays(library);
  });

  it.each(['registerFile', 'usage'] as const)(
    '%s の応答だけを失っても、後で 1 つになる',
    async (method) => {
      server.lose(method);
      const library = await device.open(hanako);
      expect(only(library).product.manual).toEqual(KETTLE.manual);
      await library.sync({ fresh: true, resend: true });
      await settle(library);
      expect(only(library).product.documents).toHaveLength(1);
      expectNoStrays(library);
    },
  );

  it('待っている間に別の人が開いたら、その人の所には何も書かない', async () => {
    const taro = await newAccount('taro');
    device.remembered = ['hanako', 'taro'];
    const { library, release } = await holding();
    const writes = server.sent.length;
    library.open(taro);
    release();
    await device.idle();
    expect(server.sent).toHaveLength(writes);
    expect(server.files.size).toBe(0);
    expect(device.store.files.size).toBe(0);
    expect(library.state().fetchingManual).toBeNull();
  });

  it('自分の側の失敗が、取得元の失敗の回数に混ざらない', async () => {
    let busy = 0;
    server.sources.set(URL, () => {
      busy += 1;
      throw new ManualRefused('unreachable', true);
    });
    server.fail('manual', 'unreachable');
    const library = await device.open(hanako);
    for (let tries = 1; tries <= 3; tries += 1) {
      server.time += 60 * 60_000;
      await device.retry();
      expect(busy).toBe(tries);
      expect(only(library).product.manual?.status).toBe(tries < 3 ? 'found' : 'failed');
      if (tries === 1) {
        // 1 回試した後に、自分の電波が切れる
        server.fail('manual', 'unreachable');
        server.time += 60 * 60_000;
        await device.retry();
        expect(library.state().manualProblem).toBe('unreachable');
        expect(only(library).product.manual?.status).toBe('found');
      }
    }
  });

  it('1 日の上限では、ほかの製品の分も取りに行かない', async () => {
    const id = ID.replace(/1$/, '2');
    const manual = { status: 'found', url: NEXT_URL, documentId: NEXT_DOCUMENT };
    await server.write(hanako, id, 1, JSON.stringify({ ...KETTLE, manual }));
    let calls = 0;
    const limited = () => {
      calls += 1;
      throw new LibraryError('daily-limit');
    };
    server.sources.set(URL, limited);
    server.sources.set(NEXT_URL, limited);
    await device.open(hanako);
    expect(calls).toBe(1);
  });
});

describe('端末の編集と、重なりの画面', () => {
  const link = { type: 'manual', name: 'メーカーの説明書', url: 'https://example.com/m' } as const;

  it('取りに行く間にオフラインで説明書のリンクを足したら、取ってきた分は使わない', async () => {
    const { library, release } = await holding();
    server.offline = true;
    expect(await library.addLink(ID, link)).toBeNull();
    release();
    await device.idle();
    server.offline = false;
    await library.sync({ fresh: true, resend: true });
    await settle(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product.documents).toEqual([]);
    expect(product.links).toMatchObject([link]);
    expect(product).not.toHaveProperty('manual');
    // 登録した分は、その場で取り消し、端末にも残さない
    expect(server.files.size).toBe(0);
    expect(device.store.files.size).toBe(0);
  });

  it.each(['mine', 'theirs'] as const)(
    '名前が重なって %s を選んでも、取ってきた書類は 1 つ残る',
    async (side) => {
      server.fail('put');
      const library = await device.open(hanako);
      server.fail('put');
      await library.edit(ID).save(input({ name: 'この端末の名前' }));
      await device.idle();
      await server.write(hanako, ID, 2, JSON.stringify({ ...KETTLE, name: 'ほかの名前' }));
      await library.sync({ fresh: true, resend: true });
      await settle(library);
      const { waiting } = only(library);
      if (waiting?.step !== 'choose') throw new Error(`choose でない: ${String(waiting?.step)}`);
      expect(waiting.conflicts.map(({ key }) => key)).toEqual(['name']);
      expect(await library.choose(ID, waiting.seen, { name: side })).toBeNull();
      await settle(library);
      expect(only(library).waiting).toBeNull();
      expect(only(library).product.documents.map(({ id }) => id)).toEqual([DOCUMENT]);
      expect(server.fetched).toHaveLength(1);
      expectNoStrays(library);
    },
  );
});
