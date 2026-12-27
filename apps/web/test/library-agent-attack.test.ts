// 「合っています」を、2 つのタブや古い内容で押す。製品とエージェントの名前は架空のもの
import { addedByAgent, type Product, uncheckedItems } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LibraryAccount } from '../src/contexts/library/index.ts';
import { FakeDevice, FakeLibraryServer, flush, newAccount, only } from './support/library.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const KETTLE: Product = addedByAgent(
  { format: 1, name: '架空のケトル', warranties: [], documents: [], editedAt: 1 },
  '架空のお手伝いさん',
  1,
);

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  await server.write(hanako, ID, 1, JSON.stringify(KETTLE));
});

const fresh = async () => only(await new FakeDevice(server, ['hanako']).open(hanako));

describe.each([
  ['つながっている', false],
  ['オフライン', true],
])('2 つのタブで同時に押す (%s)', (_label, offline) => {
  it('重なりを作らず、確かめた内容が 1 度で届く', async () => {
    const [first, second] = [await device.open(hanako), await device.open(hanako)];
    const [seenFirst, seenSecond] = [only(first), only(second)];
    server.offline = offline;
    const results = await Promise.all([first.confirm(seenFirst), second.confirm(seenSecond)]);
    expect(results.filter((result) => result === null).length).toBeGreaterThan(0);
    for (const result of results) expect([null, 'changed']).toContain(result);
    server.offline = false;
    await flush(first);
    await flush(second);
    const after = await fresh();
    expect(after.waiting).toBeNull();
    expect(uncheckedItems(after.product)).toEqual([]);
  });
});

it('古い内容を見たまま、オフラインで押しても、エージェントが直した値の印は残る', async () => {
  const library = await device.open(hanako);
  const seen = only(library);
  server.offline = true;
  expect(await library.confirm(seen)).toBeNull();
  await server.write(
    hanako,
    ID,
    2,
    JSON.stringify({
      ...KETTLE,
      price: 5000,
      agent: { ...KETTLE.agent, at: 2, action: 'edited', unchecked: ['name', 'price'] },
    }),
  );
  server.offline = false;
  await flush(library);
  const after = await fresh();
  expect(after.product).toMatchObject({ price: 5000 });
  expect(uncheckedItems(after.product)).toEqual(['price']);
});

it('ほかのタブで確かめた後に、古い内容のまま押すと、見直しになる', async () => {
  const [first, second] = [await device.open(hanako), await device.open(hanako)];
  const seen = only(second);
  expect(await first.confirm(only(first))).toBeNull();
  await flush(first);
  await flush(second);
  expect(await second.confirm(seen)).toBe('changed');
});
