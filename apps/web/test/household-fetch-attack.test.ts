// 壊しにいく側のテスト: 保管庫ごとの、説明書を取りに行く間隔。製品と URL は架空のもの
import { type Bytes, generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import { describe, expect, it } from 'vitest';
import type { LibraryApi } from '../src/contexts/library/application/ports.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer } from './support/library.ts';

const PDF: Bytes = new TextEncoder().encode('%PDF-1.7\n架空の説明書');

const newVault = async (): Promise<OpenedVault> => ({
  id: crypto.randomUUID(),
  keyVersion: 1,
  key: await importVaultKey(generateVaultKey()),
});

async function setUp() {
  const [mine, shared] = [new FakeLibraryServer(), new FakeLibraryServer()];
  const [personal, household] = [await newVault(), await newVault()];
  const account = { accountId: 'hanako', remembered: true, vaults: [personal, household] };
  const device = new FakeDevice(mine, ['hanako']);
  const serverOf = (id: string) => (id === household.id ? shared : mine);
  const holding = (id: string) => (shared.files.has(id) ? shared : mine);
  const api: LibraryApi = {
    ...mine.api,
    list: (id, ...rest) => serverOf(id).api.list(id, ...rest),
    put: (id, ...rest) => serverOf(id).api.put(id, ...rest),
    registerFile: (id, ...rest) => serverOf(id).api.registerFile(id, ...rest),
    arrivedChunks: (id) => holding(id).api.arrivedChunks(id),
    putChunk: (id, ...rest) => holding(id).api.putChunk(id, ...rest),
    chunk: (id, ...rest) => holding(id).api.chunk(id, ...rest),
  };
  const places = [
    [mine, personal],
    [shared, household],
  ] as const;
  for (const [at, [server, vault]] of places.entries()) {
    const url = `https://manuals.example.com/${String(at)}.pdf`;
    const manual = { status: 'found', url, documentId: crypto.randomUUID() };
    const product = { format: 1, name: `製品${String(at)}`, warranties: [], documents: [] };
    const json = JSON.stringify({ ...product, manual, editedAt: 1 });
    await server.write({ ...account, vaults: [vault] }, crypto.randomUUID(), 1, json);
    mine.sources.set(url, () => PDF);
  }
  const library = device.tab({ api });
  const start = async () => {
    library.open(account);
    await library.sync();
    await device.idle();
  };
  const fetched = () =>
    library.state().entries.filter(({ product }) => product.documents.length > 0).length;
  return { mine, device, library, start, fetched, account };
}

describe('取りに行く間隔', () => {
  it('上限で両方が待つ間に時計が戻っても、タイマーが来たら両方を取りに行く', async () => {
    const at = await setUp();
    at.mine.fail('manual', 'daily-limit');
    await at.start();
    expect(at.fetched()).toBe(0);
    expect(at.device.timers.size).toBe(1);
    at.device.skew = -24 * 60 * 60_000;
    await at.device.retry();
    expect(at.fetched()).toBe(2);
  });

  it('待っている間に受け取り直しても、上限の相手には頼まず、タイマーは 1 つのまま', async () => {
    const at = await setUp();
    at.mine.fail('manual', 'too-many-requests');
    await at.start();
    const asked = at.mine.fetched.length;
    await at.library.sync({ fresh: true });
    await at.device.idle();
    expect(at.mine.fetched).toHaveLength(asked);
    expect(at.device.timers.size).toBe(1);
  });

  it('鍵が替わって開き直すと、待っていた分も取りに行く', async () => {
    const at = await setUp();
    at.mine.fail('manual', 'daily-limit');
    await at.start();
    at.library.open({ ...at.account, vaults: [...at.account.vaults].reverse() });
    await at.library.sync();
    await at.device.idle();
    expect(at.fetched()).toBe(2);
  });
});
