// よそに置いた書類へのリンクを、足す・直す・外す・まとめる・書き出す。製品と URL は架空のもの
import { type LinkInput, linksOf, MAX_LINKS, type ProductLink } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { sideText } from '../src/contexts/library/ui/messages.ts';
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
} from './support/library.ts';

const MANUAL: LinkInput = {
  type: 'manual',
  name: ' 取扱説明書 ',
  url: 'https://drive.example.com/file/1',
};
const RECEIPT: LinkInput = { type: 'receipt', name: 'レシート', url: 'https://example.com/r' };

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

async function opened(at = device): Promise<Library> {
  const library = await at.open(hanako);
  if (library.state().entries.length === 0) {
    await library.edit().save(input());
    await flush(library);
  }
  return library;
}

const links = (library: Library): ProductLink[] => linksOf(only(library).product);
const add = (library: Library, link = MANUAL) => library.addLink(only(library).id, link);
function first(library: Library): ProductLink {
  const [link] = links(library);
  if (!link) throw new Error('リンクがない');
  return link;
}
const edit = (library: Library, seen: ProductLink, part: Partial<LinkInput>) =>
  library.editLink(only(library).id, seen, { ...seen, ...part });

it('オフラインで足したリンクが、暗号化されて、もう 1 台に伝わる', async () => {
  const library = await opened();
  server.offline = true;
  expect(await add(library)).toBeNull();
  const again = await device.open(hanako);
  expect(links(again)).toMatchObject([{ ...MANUAL, name: '取扱説明書' }]);
  server.offline = false;
  await flush(again);
  const second = await opened(other);
  expect(links(second)).toEqual(links(again));
  expect(only(second).product.documents).toEqual([]);
  for (const { record } of server.sent) expect(text(record)).not.toMatch(/drive|links/);
  // ファイルとしては送らない
  expect(server.files.size).toBe(0);
});

it('直して、外せる。「消したもの」には残らず、項目ごと消える', async () => {
  const library = await opened();
  await add(library);
  await add(library, RECEIPT);
  expect(await edit(library, first(library), { url: 'https://example.com/new' })).toBeNull();
  expect(links(library)).toMatchObject([{ url: 'https://example.com/new' }, RECEIPT]);
  for (const link of links(library)) {
    expect(await library.removeLink(only(library).id, link)).toBeNull();
  }
  await flush(library);
  expect(only(await opened(other)).product).not.toHaveProperty('links');
});

it('製品の編集を保存しても、リンクは残る', async () => {
  const library = await opened();
  await add(library);
  const before = links(library);
  const editor = library.edit(only(library).id);
  await editor.save({ ...toInput(editor.start), note: 'メモ' });
  expect(only(library).product).toMatchObject({ note: 'メモ', links: before });
});

it('決まりに合わないリンクは、足すことも、直すこともできない', async () => {
  const library = await opened();
  await add(library);
  for (const part of [
    { url: 'javascript:alert(1)' },
    { url: 'http://example.com/' },
    { url: 'https://user:pass@example.com/' },
    { name: ' ' },
    { name: 'あ'.repeat(101) },
  ]) {
    expect(await add(library, { ...MANUAL, ...part })).toBe('invalid');
    expect(await edit(library, first(library), part)).toBe('invalid');
  }
  expect(links(library)).toHaveLength(1);
});

it('数と、記録全体の大きさに上限がある', async () => {
  const library = await opened();
  for (let count = 0; count < MAX_LINKS; count += 1) expect(await add(library)).toBeNull();
  expect(await add(library)).toBe('too-many-links');
  // 上限に達していても、直せる
  expect(await edit(library, first(library), { name: '直した' })).toBeNull();
  for (const link of links(library)) await library.removeLink(only(library).id, link);
  const long = { ...MANUAL, url: 'https://example.com/'.padEnd(2048, 'a') };
  const results = [];
  for (let count = 0; count < MAX_LINKS; count += 1) results.push(await add(library, long));
  expect(results).toContain(null);
  expect(results.at(-1)).toBe('too-large');
  await flush(library);
  expect(library.state().unsent).toBe(0);
});

describe('ほかの端末との重なり', () => {
  it('見ている間に変わったリンクは、直しも外しもしない', async () => {
    const library = await opened();
    await add(library);
    await flush(library);
    const seen = first(library);
    const second = await opened(other);
    await edit(second, seen, { name: '相手が直した' });
    await flush(second);
    await library.sync({ fresh: true });
    expect(await edit(library, seen, { name: '自分' })).toBe('changed');
    expect(await library.removeLink(only(library).id, seen)).toBe('changed');
    expect(links(library)).toMatchObject([{ name: '相手が直した' }]);
  });

  it('つながっていない間に両方が足したら、上限を超えても、どちらも残って読める', async () => {
    const library = await opened();
    const second = await opened(other);
    server.offline = true;
    for (let count = 0; count < 15; count += 1) {
      await add(library);
      await add(second, RECEIPT);
    }
    server.offline = false;
    await flush(library);
    await flush(second);
    await flush(library);
    expect(links(library)).toHaveLength(30);
    expect(links(second)).toEqual(links(library));
    expect(await add(library)).toBe('too-many-links');
    expect(await library.removeLink(only(library).id, first(library))).toBeNull();
  });

  it('両方が直したら、種類・名前・URL を見せて選んでもらう', async () => {
    const library = await opened();
    await add(library);
    await flush(library);
    const second = await opened(other);
    server.offline = true;
    await edit(library, first(library), { url: 'https://example.com/mine' });
    await edit(second, first(second), { type: 'other', name: 'その他' });
    server.offline = false;
    await flush(second);
    await flush(library);
    const { id, waiting } = only(library);
    if (waiting?.step !== 'choose') throw new Error('重ならない');
    const [conflict] = waiting.conflicts;
    if (!conflict) throw new Error('重ならない');
    expect(sideText(conflict, 'mine')).toBe('説明書 取扱説明書\nhttps://example.com/mine');
    expect(sideText(conflict, 'theirs')).toBe(`その他\n${MANUAL.url}`);
    expect(await library.choose(id, waiting.seen, { [conflict.key]: 'mine' })).toBeNull();
    await flush(library);
    expect(links(library)).toMatchObject([{ url: 'https://example.com/mine' }]);
  });
});

it('名前の改行や、向きを変える文字で、選ぶ画面の行き先を偽れない', () => {
  const link = {
    ...({ id: 'x', type: 'manual', url: MANUAL.url } as const),
    name: '説明書\r\nhttps://safe.example/\u2028\u202e \u2066',
  };
  const conflict = { key: 'link:x', item: 'link', mine: link, theirs: undefined } as const;
  expect(sideText(conflict, 'mine')).toBe(`説明書 説明書 https://safe.example/ \n${MANUAL.url}`);
  expect(sideText(conflict, 'theirs')).toBe('なし');
});

describe('書き出し', () => {
  const read = () => Promise.resolve(null);

  it('種類・名前・URL を、JSON と CSV に入れる', async () => {
    const library = await opened();
    await add(library);
    await add(library, { ...RECEIPT, name: '1 枚目\nレシート 2 枚目 https://evil.example/' });
    const { json, files } = await exportedBy(library.exportAll());
    const { products } = JSON.parse(json) as { products: object[] };
    expect(products).toMatchObject([{ links: links(library) }]);
    const csv = text(files.get('products.csv'));
    expect(csv).toContain(',"リンク"\r\n');
    // 名前の改行で、別のリンクに見せない
    expect(csv).toContain(
      `"説明書 取扱説明書 ${MANUAL.url}\nレシート 1 枚目 レシート 2 枚目 https://evil.example/ ${RECEIPT.url}"\r\n`,
    );
  });

  it('https でない URL は、記録に紛れていても入れない', async () => {
    const library = await opened();
    await add(library);
    const { id, product } = only(library);
    const hostile = { ...first(library), id: 'x', url: 'javascript:alert(1)' };
    const items = [{ id, product: { ...product, links: [hostile, first(library)] } }];
    const { json, files } = await exportedBy(exportProducts(items, 0, read));
    expect(json + text(files.get('products.csv'))).not.toContain('javascript:');
    expect(json).toContain(MANUAL.url);
  });
});

it('ほかの端末から https でないリンクの入った記録が届いても、開かない', async () => {
  const library = await opened();
  const { id, version, product } = only(library);
  const link = { id: crypto.randomUUID(), type: 'manual', name: '説明書', url: 'javascript:1' };
  server.place({
    ...{ id, version: version + 1, changedAt: 1, keyVersion: 1, deletedAt: null },
    record: await sealJson(hanako, id, version + 1, JSON.stringify({ ...product, links: [link] })),
  });
  await library.sync({ fresh: true });
  expect(only(library)).toMatchObject({ locked: 'unread' });
  expect(links(library)).toEqual([]);
});
