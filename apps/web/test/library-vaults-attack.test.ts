// 受け取る保管庫を絞るところ (`only` と `latest`) を壊しにいく側のテスト。製品は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import { type LibraryApi, LibraryError } from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer, input, names } from './support/library.ts';

const newVault = async (): Promise<OpenedVault> => ({
  id: crypto.randomUUID(),
  keyVersion: 1,
  key: await importVaultKey(generateVaultKey()),
});

async function edit(library: Library, id: string, part: Parameters<typeof input>[0]) {
  const editor = library.edit(id);
  expect(await editor.save({ ...toInput(editor.start), ...part })).toMatchObject({
    status: 'saved',
  });
}

/** 1 つの保管庫だけのサーバーを、保管庫ごとに置く */
let mine: FakeLibraryServer;
let shared: FakeLibraryServer;
let account: LibraryAccount;
let device: FakeDevice;
let personal: OpenedVault;
let household: OpenedVault;

const serverOf = (vaultId: string) => (vaultId === household.id ? shared : mine);
const api = (): LibraryApi => ({
  ...mine.api,
  list: (vaultId, after) => serverOf(vaultId).api.list(vaultId, after),
  put: (vaultId, write) => serverOf(vaultId).api.put(vaultId, write),
});

beforeEach(async () => {
  [mine, shared] = [new FakeLibraryServer(), new FakeLibraryServer()];
  [personal, household] = [await newVault(), await newVault()];
  account = { accountId: 'hanako', remembered: true, vaults: [personal, household] };
  device = new FakeDevice(mine, ['hanako']);
});

/** ほかの端末が、製品を 1 つ書いた */
async function written(server: FakeLibraryServer, vault: OpenedVault, name: string) {
  const id = crypto.randomUUID();
  const json = JSON.stringify({ format: 1, name, warranties: [], documents: [], editedAt: 1 });
  await server.write({ ...account, vaults: [vault] }, id, 1, json);
  return id;
}

async function openBoth() {
  const ids = [
    await written(mine, personal, '自分の製品'),
    await written(shared, household, '共有の製品'),
  ] as const;
  const library = device.tab({ api: api() });
  library.open(account);
  await library.sync();
  await device.idle();
  return { library, ids };
}

describe('送った後の、書いた保管庫だけの受け取りと重なる', () => {
  it('その間に頼まれた受け取りは、ほかの保管庫も受け取る', async () => {
    const { library, ids } = await openBoth();
    const held = shared.hold('list');
    await edit(library, ids[1], { model: 'RC-55K' });
    await held.reached;
    await written(mine, personal, '別の端末で足した製品');
    const synced = library.sync();
    held.release();
    await synced;
    await device.idle();
    expect(names(library)).toContain('別の端末で足した製品');
  });

  it('その間に聞いた番号で、進んだ保管庫は受け取る', async () => {
    const { library, ids } = await openBoth();
    const held = mine.hold('list');
    await edit(library, ids[0], { model: 'RC-55K' });
    await held.reached;
    await written(shared, household, '共有に足された製品');
    const synced = library.sync({ latest: new Map([[household.id, 2]]) });
    held.release();
    await synced;
    await device.idle();
    expect(names(library)).toContain('共有に足された製品');
  });

  it('混んでいて受け取れなかった理由を、聞いていない保管庫に残さない', async () => {
    const { library, ids } = await openBoth();
    mine.fail('list', 'too-many-requests');
    await edit(library, ids[0], { model: 'RC-55K' });
    await device.idle();
    expect(library.state().problem).toBe('too-many-requests');
    await edit(library, ids[0], { model: 'RC-66K' });
    await device.idle();
    expect(library.state().problem).toBeNull();
  });

  it('受け取らなかった保管庫の失敗の理由は、残る', async () => {
    const { library, ids } = await openBoth();
    mine.fail('list', 'trouble');
    await library.sync();
    expect(library.state().problem).toBe('trouble');
    await edit(library, ids[1], { model: 'RC-55K' });
    await device.idle();
    expect(shared.products.get(ids[1])?.version).toBe(2);
    expect(library.state().problem).toBe('trouble');
  });
});

describe('番号を聞いて飛ばすとき', () => {
  it('飛ばした保管庫の送り残しは、送る', async () => {
    const { library, ids } = await openBoth();
    shared.offline = true;
    await edit(library, ids[1], { model: 'RC-55K' });
    await device.idle();
    shared.offline = false;
    const before = shared.lists.length;
    await library.sync({ latest: new Map([[household.id, 1]]) });
    await device.idle();
    expect(shared.products.get(ids[1])?.version).toBe(2);
    expect(library.state()).toMatchObject({ unsent: 0, sendProblem: null });
    // 聞くのは、書いた後の 1 回だけ
    expect(shared.lists.length).toBe(before + 1);
  });

  it('前に受け取れなかった保管庫は、番号が進んでいれば聞き直し、失敗が続けば理由を出す', async () => {
    const { library } = await openBoth();
    shared.before = (method) => {
      if (method === 'list') throw new LibraryError('trouble');
    };
    await written(shared, household, '共有に足された製品');
    const latest = new Map([[household.id, 2]]);
    expect(await library.sync({ latest })).toBe('trouble');
    expect(await library.sync({ latest })).toBe('trouble');
    expect(library.state().problem).toBe('trouble');
    shared.before = null;
    expect(await library.sync({ latest })).toBeNull();
    expect(names(library)).toContain('共有に足された製品');
    expect(library.state().problem).toBeNull();
  });

  it('聞いた番号が手元より小さければ (前の時点に戻った)、聞き直す', async () => {
    const { library } = await openBoth();
    const before = shared.lists.length;
    await library.sync({ latest: new Map([[household.id, 0]]) });
    expect(shared.lists.length).toBeGreaterThan(before);
  });
});
