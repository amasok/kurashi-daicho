// 株式分割の、その日が来たときの自動の書き込みを壊しにいくテスト (docs/assets.md の「先の日付」)。中身は架空のもの
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import { heldLots, type Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  newAccount,
  only,
  sealJson,
} from './support/library.ts';

const ID = 'a0000000-0000-4000-8000-000000000001';
// サーバーの時刻は 2027-01-15 (日本)
const PLANNED = {
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', warranties: [], documents: [] },
  ...{ editedAt: 1, asset: { type: 'stock-jp', code: '0000' } },
  lots: [{ id: '000000000001', holder: 'はると', quantity: 100, cost: 2000 }],
  stockSplits: [{ id: '000000000009', on: '2027-01-15', from: 1, to: 5 }],
};
const quantityOf = (library: Library) => heldLots(only(library).product)[0]?.quantity;

async function start() {
  const server = new FakeLibraryServer();
  const account = await newAccount('haruto');
  await server.write(account, ID, 1, JSON.stringify(PLANNED));
  const device = () => new FakeDevice(server, [account.vaults[0]?.id ?? '']);
  return { server, account, device };
}

describe('その日が来た分割の書き込み', () => {
  it('書けなくても繰り返し送り続けず、何度受け取っても 1 回分', async () => {
    const { server, account, device } = await start();
    server.fail('put');
    const library = await device().open(account);
    expect(quantityOf(library)).toBe(500);
    for (let turn = 0; turn < 3; turn += 1) {
      await library.sync();
      await flush(library);
    }
    // 落ちた 1 回と、送り直しの 1 回
    expect(server.sent.length).toBeLessThanOrEqual(2);
    expect(only(library).waiting).toBeNull();
    expect(quantityOf(library)).toBe(500);
    expect((only(library).product as Product).trades).toHaveLength(1);
  });

  it('オフラインで開き直しを重ねても、つながった後の書き込みは 1 回', async () => {
    const { server, account, device } = await start();
    const own = device();
    // 予定のまま受け取った後、オフラインで、その日になる
    server.time -= 9 * 24 * 60 * 60_000;
    const library = await own.open(account);
    await flush(library);
    expect(quantityOf(library)).toBe(100);
    server.offline = true;
    server.time += 9 * 24 * 60 * 60_000;
    for (let turn = 0; turn < 3; turn += 1) await library.sync().catch(() => undefined);
    server.offline = false;
    for (let turn = 0; turn < 3; turn += 1) {
      await library.sync();
      await flush(library);
    }
    expect(server.sent.length).toBeLessThanOrEqual(1);
    expect(quantityOf(library)).toBe(500);
  });

  it('見るだけの保管庫には、見せるだけで書かない', async () => {
    const [mine, shared] = [new FakeLibraryServer(), new FakeLibraryServer()];
    const key = async () => ({
      ...{ id: crypto.randomUUID(), keyVersion: 1 },
      key: await importVaultKey(generateVaultKey()),
    });
    const [personal, household] = [await key(), await key()];
    const account: LibraryAccount = {
      ...{ accountId: 'sora', remembered: true },
      vaults: [personal, household],
    };
    const record = await sealJson(
      { ...account, vaults: [household] },
      ID,
      1,
      JSON.stringify(PLANNED),
    );
    shared.place({
      ...{ id: ID, version: 1, changedAt: shared.time, keyVersion: 1, record, deletedAt: null },
      createdBy: 'aoi',
    } as never);
    const serverOf = (vaultId: string) => (vaultId === household.id ? shared : mine);
    const device = new FakeDevice(mine, ['sora']);
    const library = device.tab({
      api: {
        ...mine.api,
        list: (vaultId, ...rest) => serverOf(vaultId).api.list(vaultId, ...rest),
        put: (vaultId, ...rest) => serverOf(vaultId).api.put(vaultId, ...rest),
      },
    });
    library.follow(
      new Map([
        [
          household.id,
          { paused: false, canChange: false, isOwned: false, name: 'みどり家', people: [] },
        ],
      ]),
    );
    library.open(account);
    for (let turn = 0; turn < 3; turn += 1) {
      await library.sync();
      await device.idle();
    }
    expect(quantityOf(library)).toBe(500);
    expect([shared.sent, mine.sent]).toEqual([[], []]);
  });
});
