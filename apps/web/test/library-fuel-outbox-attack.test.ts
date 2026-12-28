// 給油以外を足して 31 KiB を超えるときに、送信待ちが古い給油をまとめること。値は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import { type Fill, MAX_LIVE_RECORD_BYTES, type Product } from '@torisetsu/domain/library';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
} from './support/library.ts';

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

const fills: Fill[] = Array.from({ length: 30 }, (_, index) => ({
  id: String(index).padStart(12, '0'),
  on: `2026-10-${String(index + 1).padStart(2, '0')}` as Fill['on'],
  ...{ price: 6500, quantity: 38.52, odometer: 1000 + index * 300, shop: 'ほしぞら商店' },
}));
const long = 'メモ'.repeat(200);

/** 給油 30 回の入った車を、メモを長くすると超える大きさで置く */
async function nearLimit(free = 400): Promise<{ library: Library; id: string }> {
  const library = await device.open(hanako);
  await library.edit().save(input());
  await flush(library);
  const { id, product } = only(library);
  const car = { ...product, kind: 'car', fuel: fills };
  const size = (value: object) => new TextEncoder().encode(JSON.stringify(value)).length + 29;
  const filler = 'x'.repeat(MAX_LIVE_RECORD_BYTES - free - size({ ...car, later: '' }));
  await server.write(hanako, id, 2, JSON.stringify({ ...car, later: filler }));
  await library.sync();
  expect(only(library).product.fuel).toHaveLength(30);
  return { library, id };
}

function save(library: Library, part: Parameters<typeof input>[0]) {
  const editor = library.edit(only(library).id);
  return editor.save({ ...toInput(editor.start), ...part });
}

/** まとめた後も、どの給油も並びか合計に 1 度ずつあり、大きさに収まる */
function expectFolded(product: Product) {
  const listed = product.fuel?.length ?? 0;
  const counted = (product.fuelYears ?? []).reduce((sum, { count }) => sum + count, 0);
  expect(listed).toBeLessThan(30);
  expect(listed).toBeGreaterThanOrEqual(10);
  expect(listed + counted).toBe(30);
}

const sentSizes = () => server.sent.map(({ record }) => record.length);
const onOther = async () => only(await other.open(hanako)).product as Product;

describe('給油以外を足して超える', () => {
  it('送る前にまとめ、送ったものと端末の内容が同じになる', async () => {
    const { library } = await nearLimit();
    expect(await save(library, { note: long })).toMatchObject({ status: 'saved' });
    await flush(library);
    const product = only(library).product as Product;
    expectFolded(product);
    expect(product.note).toBe(long);
    expect(Math.max(...sentSizes())).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    expect(await onOther()).toEqual(product);
    expect(library.state().unsent).toBe(0);
  });

  it('つながっていない間に保存し、開き直しても、まとめた内容のまま送る', async () => {
    const { library } = await nearLimit();
    server.offline = true;
    expect(await save(library, { note: long })).toMatchObject({ status: 'saved' });
    await device.idle();
    const shown = only(library).product as Product;
    expectFolded(shown);
    const again = await device.open(hanako);
    expect(only(again).product).toEqual(shown);
    server.offline = false;
    await flush(again);
    expect(await onOther()).toEqual(shown);
  });

  it('送り始めた後の「次」で超えても、まとめて送る', async () => {
    const { library } = await nearLimit();
    const held = server.hold('put');
    await save(library, { name: '先の直し' });
    await held.reached;
    expect(await save(library, { note: long })).toMatchObject({ status: 'saved' });
    const shown = only(library).product as Product;
    expectFolded(shown);
    // 「次」のある間に、もう一度直す
    expect(await save(library, { nickname: 'あだ名' })).toMatchObject({ status: 'saved' });
    held.release();
    await flush(library);
    await device.idle();
    await flush(library);
    const product = only(library).product as Product;
    expectFolded(product);
    expect(product).toMatchObject({ note: long, nickname: 'あだ名' });
    expect(await onOther()).toEqual(product);
    expect(library.state().unsent).toBe(0);
    expect(Math.max(...sentSizes())).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
  });

  const sell = (library: Library) =>
    library.dispose(only(library), '2026-12-01' as Fill['on'], {
      ...{ how: 'sold', amount: 300_000, to: 'ほしぞら商店' },
    });

  it('画面の保存を通らない操作 (手放す) でも、まとめて送る', async () => {
    const { library } = await nearLimit(30);
    expect(await sell(library)).toBeNull();
    await flush(library);
    const product = only(library).product as Product;
    expectFolded(product);
    expect(product.disposal).toMatchObject({ how: 'sold' });
    expect(await onOther()).toEqual(product);
  });

  it('送り始めた後の「次」が、手放す操作でも、まとめて送る', async () => {
    const { library } = await nearLimit(40);
    const held = server.hold('put');
    // 上限に収まる小さな直しを、先に送り始める
    await save(library, { nickname: 'a' });
    await held.reached;
    expect(only(library).product.fuel).toHaveLength(30);
    expect(await sell(library)).toBeNull();
    const shown = only(library).product as Product;
    expectFolded(shown);
    held.release();
    await flush(library);
    await device.idle();
    await flush(library);
    expect(library.state().unsent).toBe(0);
    expect(await onOther()).toEqual(shown);
    expect(Math.max(...sentSizes())).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
  });

  it('まとめても収まらなければ、断り、給油も中身も変えない', async () => {
    const { library } = await nearLimit(100);
    const before = only(library).product;
    const sent = server.sent.length;
    expect(await save(library, { note: 'あ'.repeat(2000) })).toEqual({
      status: 'failed',
      problem: 'too-large',
    });
    expect(only(library).product).toEqual(before);
    expect(library.state().unsent).toBe(0);
    expect(server.sent).toHaveLength(sent);
  });

  it('超えたままでも、消すことはでき、給油はまとめない', async () => {
    const { library } = await nearLimit(0);
    expect(await library.remove(only(library))).toBeNull();
    await flush(library);
    expect((await onOther()).fuel).toHaveLength(30);
  });
});
