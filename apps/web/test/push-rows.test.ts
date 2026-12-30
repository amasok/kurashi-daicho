// 通知を受けた Service Worker が、端末の DB を読むところ (device-rows と library-rows)。
// 画面のない所で動くので、作らず、書かず、読めないものを「ない」と取り違えないこと。中身は架空のもの
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readCopy, readOpenDevice } from '../src/app/push/rows.ts';
import { FakeIndexedDb } from './support/indexed-db.ts';

const KEY = ['hanako', 'vault-1', 'product-1'];
const state = { id: 'product-1', version: 3 };
const copied = { format: 1, product: { copy: { state }, unread: null } };
const device = { accountId: 'hanako', deviceId: 'device-1', vaults: [] };
let db: FakeIndexedDb;

beforeEach(() => {
  db = new FakeIndexedDb();
  vi.stubGlobal('indexedDB', db.globals.indexedDB);
});
afterEach(() => {
  expect(db.opened).toBe(0);
  vi.unstubAllGlobals();
});

type Rows = Parameters<FakeIndexedDb['seed']>[2][string];
const library = (products: Rows, outbox: Rows = [], version = 4) => {
  db.seed('torisetsu-library', version, { products, outbox });
};
const read = () => readCopy('hanako', 'vault-1', 'product-1');

it('DB がなければ、作らずに、ないと答える', async () => {
  expect(await read()).toBeNull();
  expect(await readOpenDevice(0)).toBeNull();
  expect(db.names).toEqual([]);
});

it('画面が DB の版を上げた後でも読む', async () => {
  library([[KEY, copied]], [], 9);
  expect(await read()).toEqual(state);
});

it('画面が DB の版を上げようとしたら、読み終えて閉じ、止めない', async () => {
  library([[KEY, copied]]);
  db.isUpgradeWaiting = true;
  expect(await read()).toEqual(state);
  expect(db.gaveWay).toBe(1);
});

it.each([
  ['行がない', [], []],
  ['知らない版', [[KEY, { ...copied, format: 2 }]], []],
  ['壊れた行', [[KEY, null]], []],
  ['送っていない変更がある', [[KEY, copied]], [[KEY, {}]]],
  ['読めていない版がある', [[KEY, { ...copied, product: { ...copied.product, unread: {} } }]], []],
] satisfies [string, Rows, Rows][])('%sなら、控えを使わない', async (_, products, outbox) => {
  library(products, outbox);
  expect(await read()).toBeNull();
});

it('開けないときと、鍵の行を読めないときは、鍵がないことにせず、失敗にする', async () => {
  for (const broken of [{ format: 2 }, { format: 1 }, null]) {
    db.seed('torisetsu', 1, { devices: [['current', broken]], flags: [] });
    await expect(readOpenDevice(0)).rejects.toThrow();
    expect(db.rows('torisetsu', 'devices')).toEqual([['current', broken]]);
  }
  db.refuseOpen = 'UnknownError';
  await expect(readOpenDevice(0)).rejects.toThrow('開けない');
  await expect(read()).rejects.toThrow('開けない');
});

it('ログアウトの途中か、使わない間に閉じていれば、鍵が残っていても使わない', async () => {
  const open = (flags: Rows) => {
    db.seed('torisetsu', 1, { devices: [['current', { format: 1, device }]], flags });
    return readOpenDevice(1000);
  };
  expect(await open([])).toMatchObject({ accountId: 'hanako', view: null });
  expect(await open([['logout-pending', true]])).toBeNull();
  expect(await open([['idle-lock', { lastUsedAt: 1000, locked: true }]])).toBeNull();
});
