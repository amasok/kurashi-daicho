// リンクを、失敗・同時の操作・大きさの上限で壊しにいく。製品と URL は架空のもの
import { type LinkInput, linksOf, MAX_LINKS } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
} from './support/library.ts';

const SHORT: LinkInput = { type: 'manual', name: '説明書', url: 'https://example.com/a' };
/** 長い URL のリンク。14 個で 1 台の記録は上限の中、2 台分は大きく超える */
const LONG: LinkInput = { ...SHORT, url: 'https://example.com/'.padEnd(1900, 'a') };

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

const links = (library: Library) => linksOf(only(library).product);
const add = (library: Library, link = SHORT) => library.addLink(only(library).id, link);
const remove = async (library: Library) => {
  const [first] = links(library);
  if (!first) throw new Error('リンクがない');
  return library.removeLink(only(library).id, first);
};

it('上限の 1 つ手前で、同時に 2 つ足しても、1 つだけ入る', async () => {
  const library = await opened();
  for (let count = 1; count < MAX_LINKS; count += 1) await add(library);
  const results = await Promise.all([add(library), add(library)]);
  expect(results.sort()).toEqual(['too-many-links', null].sort());
  expect(links(library)).toHaveLength(MAX_LINKS);
});

it('つながらない・答えが届かないあとに送り直しても、リンクは 1 つのまま', async () => {
  const library = await opened();
  server.lose('put');
  expect(await add(library)).toBeNull();
  await flush(library);
  await device.retry();
  server.fail('put');
  await add(library, { ...SHORT, url: 'https://example.com/b' });
  await flush(library);
  await device.retry();
  await flush(library);
  const second = await opened(other);
  expect(links(second).map(({ url }) => url)).toEqual([
    'https://example.com/a',
    'https://example.com/b',
  ]);
});

it('製品のほかの欄を直しても、リンクは残る', async () => {
  const library = await opened();
  await add(library);
  const before = links(library);
  await library.edit(only(library).id).save(input({ nickname: '台所の' }));
  await flush(library);
  expect(only(library).product.nickname).toBe('台所の');
  expect(links(await opened(other))).toEqual(before);
});

describe('2 台の分をまとめて、記録の大きさの上限を超えた', () => {
  async function overflow(): Promise<Library> {
    const library = await opened();
    const second = await opened(other);
    server.offline = true;
    for (let count = 0; count < 14; count += 1) {
      expect(await add(library, LONG)).toBeNull();
      expect(await add(second, LONG)).toBeNull();
    }
    server.offline = false;
    await flush(second);
    await flush(library);
    return library;
  }

  it('どちらのリンクも、端末に残る', async () => {
    const library = await overflow();
    expect(links(library)).toHaveLength(28);
  });

  it('1 つずつ外して、送れる大きさまで減らせる', async () => {
    const library = await overflow();
    // 1 つ外しただけでは、まだ大きい。それでも外せないと、いつまでも減らせない
    while (links(library).length > 10) expect(await remove(library)).toBeNull();
    expect(links(library)).toHaveLength(10);
    await flush(library);
    expect(library.state().unsent).toBe(0);
  });
});
