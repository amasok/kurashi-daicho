// 共有の保管庫の中身を壊しにいく。順番の入れ替わり、控えを置けないとき、人の切り替え。製品も人も架空のもの
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { LibraryError, type ProductState } from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { VaultPerson } from '../src/contexts/library/application/profile.ts';
import type { Library, LibraryAccount, VaultAccess } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer, sealJson } from './support/library.ts';

const newKey = () => importVaultKey(generateVaultKey());
const person = (accountId: string, name: string, part: Partial<VaultPerson> = {}) => ({
  ...{ accountId, name, isOwner: false, canChange: true, isSelf: false, joinedAt: 1 },
  ...part,
});
const ACCESS: VaultAccess = {
  ...{ paused: false, canChange: true, isOwned: false, name: 'みどり家' },
  people: [
    person('aoi', 'あおい', { isOwner: true }),
    person('sora', 'そら', { isSelf: true, joinedAt: 2 }),
  ],
};

let mine: FakeLibraryServer;
let shared: FakeLibraryServer;
let device: FakeDevice;
let personal: OpenedVault;
let household: OpenedVault;
let account: LibraryAccount;
let library: Library;

const tab = () => {
  const serverOf = (vaultId: string) => (vaultId === household.id ? shared : mine);
  return device.tab({
    api: {
      ...mine.api,
      list: (vaultId, ...rest) => serverOf(vaultId).api.list(vaultId, ...rest),
      put: (vaultId, ...rest) => serverOf(vaultId).api.put(vaultId, ...rest),
    },
  });
};

beforeEach(async () => {
  [mine, shared] = [new FakeLibraryServer(), new FakeLibraryServer()];
  personal = { id: crypto.randomUUID(), keyVersion: 1, key: await newKey() };
  household = { id: crypto.randomUUID(), keyVersion: 1, key: await newKey() };
  account = { accountId: 'sora', remembered: true, vaults: [personal, household] };
  device = new FakeDevice(mine, ['sora']);
  library = tab();
});

async function place(createdBy: string) {
  const id = crypto.randomUUID();
  const json = JSON.stringify({
    ...{ format: 1, name: '架空の炊飯器', warranties: [], documents: [], editedAt: 1 },
  });
  const record = await sealJson({ ...account, vaults: [household] }, id, 1, json);
  shared.place({
    ...{ id, version: 1, changedAt: shared.time, keyVersion: 1, record, deletedAt: null },
    createdBy,
  } as ProductState);
  return id;
}
const follow = (part: Partial<VaultAccess> = {}) => {
  library.follow(new Map([[household.id, { ...ACCESS, ...part }]]));
};
async function open(next = account) {
  library.open(next);
  await library.sync();
  await device.idle();
}
const entryOf = (id: string) =>
  library.state().entries.find((entry) => entry.id === id) ?? expect.fail('製品がない');
const holder = () =>
  library.state().vaults.find(({ id }) => id === household.id) ?? expect.fail('保管庫がない');
const kept = () => device.store.vaults.get(`sora ${household.id}`)?.profile;
/** つながらずに開き直す */
async function reopenOffline(next = account) {
  library.close();
  library = tab();
  shared.offline = mine.offline = true;
  library.open(next);
  await expect.poll(() => library.state().status).toBe('open');
}

describe('聞いた様子と開く順番', () => {
  it('控えを読んでいる間に下げられたら、古い控えで戻さず、置き直す', async () => {
    await open();
    follow();
    await expect.poll(kept).toBeDefined();
    const before = kept();
    library.close();
    library = tab();
    const reading = Promise.withResolvers<undefined>();
    const released = Promise.withResolvers<undefined>();
    const read = device.store.profile.bind(device.store);
    device.store.profile = async (at) => {
      const found = await read(at);
      reading.resolve(undefined);
      await released.promise;
      return found;
    };
    library.open(account);
    await reading.promise;
    follow({ canChange: false, name: '新しい名前' });
    released.resolve(undefined);
    await expect.poll(() => library.state().status).toBe('open');
    expect(holder()).toMatchObject({ canChange: false, name: '新しい名前' });
    await expect.poll(() => kept() === before).toBe(false);
    await reopenOffline();
    expect(holder()).toMatchObject({ canChange: false, name: '新しい名前' });
  });

  it('送っている間に見るだけになったら、脇に置いて、自分の保管庫に入れられる', async () => {
    const id = await place('sora');
    follow();
    await open();
    const sending = shared.hold('put');
    const editor = library.edit(id);
    await editor.save({ ...toInput(editor.start), model: 'B' });
    await sending.reached;
    follow({ canChange: false });
    shared.fail('put', 'view-only');
    sending.release();
    await device.idle();
    const { waiting } = entryOf(id);
    expect(waiting).toMatchObject({ step: 'refused', reason: 'view-only' });
    expect(await library.takeOut(id, waiting?.seen ?? '')).toBeNull();
    await device.idle();
    expect(library.state().unsent).toBe(0);
    expect(mine.products.size).toBe(1);
  });
});

describe('控えを置けないとき', () => {
  it('置くのに失敗しても使え、次に聞いたときに置く', async () => {
    await open();
    const keep = device.store.keepProfile.bind(device.store);
    let failures = 0;
    device.store.keepProfile = () => {
      failures += 1;
      return Promise.reject(new Error('full'));
    };
    follow();
    await expect.poll(() => failures).toBe(1);
    expect(holder().name).toBe('みどり家');
    device.store.keepProfile = keep;
    follow({ canChange: false });
    await expect.poll(kept).toBeDefined();
    await reopenOffline();
    expect(holder()).toMatchObject({ canChange: false, name: 'みどり家' });
  });

  it('控えを読めなくても、開ける', async () => {
    await place('aoi');
    await open();
    follow({ canChange: false });
    await expect.poll(kept).toBeDefined();
    device.store.profile = () => Promise.reject(new Error('broken'));
    await reopenOffline();
    expect(library.state().entries).toHaveLength(1);
    expect(holder()).toMatchObject({ name: null, canChange: true });
  });

  it.each([
    ['中身が空', { keyVersion: 1, content: new Uint8Array() }],
    ['知らない鍵の版', { keyVersion: 9, content: new Uint8Array(40) }],
    ['中身がない', { keyVersion: 1 } as never],
  ])('%sの控えでも、開ける', async (_, broken) => {
    await place('aoi');
    await open();
    follow();
    await expect.poll(kept).toBeDefined();
    const row = device.store.vaults.get(`sora ${household.id}`);
    if (row) row.profile = broken;
    await reopenOffline();
    expect(library.state().entries).toHaveLength(1);
    expect(holder().name).toBeNull();
  });
});

describe('鍵と人が替わる', () => {
  it('鍵を入れ替えた後も、前の鍵の控えで、名前と見るだけが分かる', async () => {
    await open();
    follow({ canChange: false });
    await expect.poll(kept).toBeDefined();
    const rotated = {
      ...account,
      vaults: [personal, { ...household, keyVersion: 2, key: await newKey(), previous: [] }],
    };
    rotated.vaults[1] = {
      ...(rotated.vaults[1] as OpenedVault),
      previous: [{ keyVersion: 1, key: household.key }],
    };
    await reopenOffline(rotated);
    expect(holder()).toMatchObject({ canChange: false, name: 'みどり家' });
  });

  it('同じ端末で人を替えても、前の人の控えを読まず、書き換えない', async () => {
    device.remembered = ['sora', 'umi'];
    await open();
    follow({ canChange: false });
    await expect.poll(kept).toBeDefined();
    const own = kept();
    await open({ ...account, accountId: 'umi' });
    expect(holder()).toMatchObject({ name: null, people: [], canChange: true });
    follow({ name: 'うみから見た名前' });
    await expect.poll(() => device.store.vaults.get(`umi ${household.id}`)?.profile).toBeDefined();
    expect(kept()).toBe(own);
    await reopenOffline();
    expect(holder()).toMatchObject({ name: 'みどり家', canChange: false });
  });
});

describe('入れた人', () => {
  it('消して戻した後に受け取れないまま開き直しても、入れた人が変わらない', async () => {
    const id = await place('aoi');
    follow();
    await open();
    // 書けた後の版は、受け取れない
    shared.before = (method) => {
      if (method === 'list') throw new LibraryError('unreachable');
    };
    expect(await library.remove(entryOf(id))).toBeNull();
    await device.idle();
    expect(await library.restore(entryOf(id))).toBeNull();
    await device.idle();
    expect(entryOf(id)).toMatchObject({ waiting: null, createdBy: 'aoi' });
    await reopenOffline();
    expect(entryOf(id).createdBy).toBe('aoi');
  });
});
