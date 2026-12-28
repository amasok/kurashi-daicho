// エージェントが公式サイトを渡す (docs/stage-4.md の「公式サイトの画像」)。サイトも製品も架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import { count, dump } from './support/client.ts';
import { Files } from './support/files.ts';
import {
  addProduct,
  Agent,
  connect,
  newProduct,
  openRecord,
  sealProduct,
  setUp as setUpAgent,
} from './support/mcp.ts';
import { serveSites } from './support/site.ts';

const SITE = 'https://www.example.com/products/kt-1/';
const OTHER = 'https://www.example.org/';
const KETTLE = { name: '架空のケトル', model: 'KT-1' };

interface Result {
  readonly added?: boolean;
  readonly updated?: boolean;
  readonly product: {
    readonly id: string;
    readonly version: number;
    readonly siteUrl?: string;
    readonly picture: string;
  };
}

let requests: ReturnType<typeof serveSites>;
beforeEach(() => {
  requests = serveSites({});
});

async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const update = (input: object, agent = made.agent) => agent.read<Result>('update_product', input);
  return { ...made, remover, update };
}

const uuid = () => crypto.randomUUID();
describe('公式サイトの URL', () => {
  it('車でも、足すか後から渡すと、同じ状態になる', async () => {
    const { account, agent, update } = await setUp();
    const car = { kind: 'car', name: '架空のあおぞら号' };
    const { product } = await agent.read<Result>('add_product', { ...car, siteUrl: SITE });
    expect(product).toMatchObject({ siteUrl: SITE, picture: 'found' });
    const { id, version } = product;
    expect(await update({ id, version, siteUrl: OTHER })).toMatchObject({
      updated: true,
      product: { siteUrl: OTHER, picture: 'found' },
    });
    expect((await openRecord(account, id)).sitePicture).toMatchObject({ url: OTHER });
  });

  it('足すと、端末が画像を取りに行く状態になる。ここでは見に行かず、数えない', async () => {
    const { account, agent } = await setUp();
    const input = { ...KETTLE, siteUrl: 'HTTPS://WWW.Example.com/products/kt-1/' };
    const { added, product } = await agent.read<Result>('add_product', input);
    expect(added).toBe(true);
    expect(product).toMatchObject({ siteUrl: SITE, picture: 'found' });
    const record = await openRecord(account, product.id);
    expect(record.siteUrl).toBe(SITE);
    expect(record.sitePicture).toEqual({
      status: 'found',
      url: SITE,
      documentId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
    });
    expect(record.agent?.unchecked).toContain('siteUrl');
    expect(await agent.read('get_product', { id: product.id })).toMatchObject({
      siteUrl: SITE,
      picture: 'found',
    });
    expect((await agent.read('find_products', { query: 'example.com' })).products).toHaveLength(1);
    expect(requests).toHaveLength(0);
    expect(await count('manual_fetches')).toBe(0);
    expect(await dump()).not.toContain('example.com');
  });

  it('渡さなければ、いままでどおり', async () => {
    const { account, agent } = await setUp();
    const { product } = await agent.read<Result>('add_product', KETTLE);
    expect(product.picture).toBe('none');
    const record = await openRecord(account, product.id);
    expect(record).not.toHaveProperty('siteUrl');
    expect(record).not.toHaveProperty('sitePicture');
  });

  it('サーバーが行けない所なら、URL だけを残す', async () => {
    const { account, agent } = await setUp();
    const siteUrl = 'https://www.example.com:8443/';
    const { product } = await agent.read<Result>('add_product', { ...KETTLE, siteUrl });
    expect(product).toMatchObject({ siteUrl, picture: 'none' });
    expect(await openRecord(account, product.id)).not.toHaveProperty('sitePicture');
  });

  it.each([
    'http://www.example.com/',
    'javascript:alert(1)',
    'https://user:himitsu@example.com/',
    `https://example.com/${'a'.repeat(2048)}`,
    '',
    1,
  ])('リンクと同じ決まりで断る: %s', async (siteUrl) => {
    const { library, account, agent } = await setUp();
    const id = await addProduct(library, account);
    for (const [name, input] of [
      ['add_product', { ...KETTLE, siteUrl }],
      ['update_product', { id, version: 1, siteUrl }],
    ] as const) {
      const { isError, text } = await agent.result(name, input);
      expect([isError, text]).toEqual([true, expect.stringContaining('siteUrl は')]);
      expect(text).not.toContain('himitsu');
    }
  });
});

describe('後から渡す', () => {
  it('写真がなければ取りに行かせる。送り直しは変わりなしで、ID も変えない', async () => {
    const { account, library, update } = await setUp();
    const id = await addProduct(library, account);
    expect(await update({ id, version: 1, siteUrl: SITE })).toMatchObject({
      updated: true,
      product: { version: 2, siteUrl: SITE, picture: 'found' },
    });
    const { sitePicture, agent } = await openRecord(account, id);
    expect(agent?.unchecked).toEqual(['siteUrl']);
    expect((await update({ id, version: 2, siteUrl: SITE })).updated).toBe(false);
    expect((await openRecord(account, id)).sitePicture).toEqual(sitePicture);
    // 違うサイトにすると、ID も新しくする
    await update({ id, version: 2, siteUrl: OTHER });
    const after = await openRecord(account, id);
    expect(after.sitePicture).toMatchObject({ status: 'found', url: OTHER });
    expect(after.sitePicture?.documentId).not.toBe(sitePicture?.documentId);
    expect(requests).toHaveLength(0);
  });

  it('人が付けた写真には触れない', async () => {
    const { account, library, update } = await setUp();
    const [id, documentId] = [uuid(), uuid()];
    const fileId = await new Files(library).upload();
    const files = [{ id: fileId, key: 'A'.repeat(43), type: 'jpeg', size: 84, pages: 1 }];
    const photo = {
      documents: [{ id: documentId, type: 'other', name: '製品の写真', files }],
      picture: { documentId, thumbnail: 'AAAA' },
    };
    await library.write(id, 0, {
      record: await sealProduct(account, id, newProduct(photo)),
      fileIds: [fileId],
    });
    expect(await update({ id, version: 1, siteUrl: SITE })).toMatchObject({
      updated: true,
      product: { siteUrl: SITE, picture: 'attached' },
    });
    const record = await openRecord(account, id);
    expect(record).toMatchObject(photo);
    expect(record).not.toHaveProperty('sitePicture');
  });

  it('失敗した後や、人が写真を消した後に同じ URL を渡しても、また取りに行かせない', async () => {
    const { account, library, agent, update } = await setUp();
    const sitePicture = { status: 'failed', url: SITE, documentId: uuid(), reason: 'no_image' };
    const failed = await addProduct(library, account, { siteUrl: SITE, sitePicture });
    const removed = await addProduct(library, account, { siteUrl: SITE });
    expect(await agent.read('get_product', { id: failed })).toMatchObject({ picture: 'failed' });
    for (const id of [failed, removed]) {
      expect((await update({ id, version: 1, siteUrl: SITE })).updated).toBe(false);
    }
    // ほかを直しても、状態はそのまま
    await update({ id: failed, version: 1, siteUrl: SITE, note: 'メモ' });
    expect((await openRecord(account, failed)).sitePicture).toEqual(sitePicture);
    await update({ id: removed, version: 1, siteUrl: SITE, note: 'メモ' });
    expect(await openRecord(account, removed)).not.toHaveProperty('sitePicture');
  });

  it('空にするには「削除」の許可が要る。待つのもやめる', async () => {
    const { account, library, agent, remover, update } = await setUp();
    const sitePicture = { status: 'found', url: SITE, documentId: uuid() };
    const id = await addProduct(library, account, { siteUrl: SITE, sitePicture });
    const input = { id, version: 1, siteUrl: null };
    expect((await agent.result('update_product', input)).isError).toBe(true);
    expect((await update(input, remover)).product).toMatchObject({ version: 2, picture: 'none' });
    const record = await openRecord(account, id);
    expect(record).not.toHaveProperty('siteUrl');
    expect(record).not.toHaveProperty('sitePicture');
  });
});
