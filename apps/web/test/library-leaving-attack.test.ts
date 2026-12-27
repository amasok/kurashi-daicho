// もう入っていない保管庫に残った変更と、鍵の入れ替えと重なるオフラインの編集を、壊しにいく。製品は架空のもの
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LibraryApi, LibraryStore } from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer, flush, input, names } from './support/library.ts';
import { jpeg } from './support/photos.ts';

const newKey = () => importVaultKey(generateVaultKey());

let mine: FakeLibraryServer;
let shared: FakeLibraryServer;
let device: FakeDevice;
let personal: OpenedVault;
let household: OpenedVault;
let account: LibraryAccount;
let library: Library;

beforeEach(async () => {
  [mine, shared] = [new FakeLibraryServer(), new FakeLibraryServer()];
  personal = { id: crypto.randomUUID(), keyVersion: 1, key: await newKey() };
  household = { id: crypto.randomUUID(), keyVersion: 1, key: await newKey() };
  account = { accountId: 'hanako', remembered: true, vaults: [personal, household] };
  device = new FakeDevice(mine, ['hanako']);
  library = device.tab({ api: api() });
});

function api(): LibraryApi {
  const serverOf = (vaultId: string) => (vaultId === household.id ? shared : mine);
  const holding = (fileId: string) => (shared.files.has(fileId) ? shared : mine);
  return {
    ...mine.api,
    list: (vaultId, ...rest) => serverOf(vaultId).api.list(vaultId, ...rest),
    put: (vaultId, ...rest) => serverOf(vaultId).api.put(vaultId, ...rest),
    registerFile: (vaultId, ...rest) => serverOf(vaultId).api.registerFile(vaultId, ...rest),
    arrivedChunks: (id) => holding(id).api.arrivedChunks(id),
    putChunk: (id, ...rest) => holding(id).api.putChunk(id, ...rest),
    chunk: (id, ...rest) => holding(id).api.chunk(id, ...rest),
  };
}

const left = (): LibraryAccount => ({ ...account, vaults: [personal], ended: [household] });

async function open(next: LibraryAccount = account, tab = library) {
  tab.open(next);
  await tab.sync();
  await device.idle();
}

/** 共有の保管庫に、送っていない変更を 1 つ残して外れる */
async function leftWithEdit() {
  const id = crypto.randomUUID();
  await shared.write(
    { ...account, vaults: [household] },
    id,
    1,
    JSON.stringify({
      ...{ format: 1, name: '共有の製品', warranties: [], documents: [], editedAt: 1 },
    }),
  );
  await open();
  expect(await library.addDocument(id, { type: 'other', name: '紙', pages: [jpeg()] })).toBeNull();
  await flush(library);
  shared.offline = true;
  const editor = library.edit(id);
  await editor.save({ ...toInput(editor.start), model: 'RC-55K' });
  expect(
    await library.addDocument(id, { type: 'other', name: '送る前の紙', pages: [jpeg()] }),
  ).toBeNull();
  await device.idle();
  return id;
}

const leftover = (tab = library) => tab.state().leftovers[0] ?? expect.fail('残っていない');
const personalCopies = () => mine.products.size;

describe('外れた後の残りを移す途中で失敗する', () => {
  it('自分だけの保管庫に置けなければ、残りは消えず、書きかけのファイルも残さない。直れば 1 回で入る', async () => {
    const id = await leftWithEdit();
    await open(left());
    const files = device.store.files.size;
    device.store.full = true;
    expect(await library.takeOut(id, leftover().seen)).toBe('not-kept');
    await device.idle();
    expect(library.state().leftovers).toHaveLength(1);
    expect(device.store.files.size).toBe(files);
    expect(device.forgotten).toEqual([]);
    expect(device.store.pending()).toHaveLength(1);
    device.store.full = false;
    expect(await library.takeOut(id, leftover().seen)).toBeNull();
    await flush(library);
    expect(personalCopies()).toBe(1);
    expect(device.forgotten).toEqual([household.id]);
  });

  it('書類を暗号化し直した後で記録を置けなければ、置いた書類を消し、残りは残す', async () => {
    const id = await leftWithEdit();
    library.close();
    let failing = false;
    const store = new Proxy(device.store, {
      get(target, name) {
        const value = Reflect.get(target, name) as unknown;
        if (typeof value !== 'function') return value;
        if (name !== 'update') return (value as () => unknown).bind(target);
        return (...args: Parameters<LibraryStore['update']>) =>
          failing && args[1] === personal.id
            ? Promise.reject(new Error('full'))
            : target.update(...args);
      },
    }) as LibraryStore;
    library = device.tab({ api: api(), store });
    await open(left());
    const files = [...device.store.files.keys()].sort();
    failing = true;
    expect(await library.takeOut(id, leftover().seen)).toBe('not-kept');
    await device.idle();
    expect([...device.store.files.keys()].sort()).toEqual(files);
    expect(library.state().leftovers).toHaveLength(1);
    expect(personalCopies()).toBe(0);
  });

  it('入れた後に、開き直す (閉じたタブの代わり) と、残りは出ない', async () => {
    const id = await leftWithEdit();
    await open(left());
    mine.offline = true;
    expect(await library.takeOut(id, leftover().seen)).toBeNull();
    await device.idle();
    library.close();
    mine.offline = false;
    const next = device.tab({ api: api() });
    await open(left(), next);
    await flush(next);
    expect(next.state().leftovers).toEqual([]);
    expect(names(next)).toEqual(['共有の製品']);
    expect(personalCopies()).toBe(1);
  });

  it('2 つのタブで順に入れても、1 つだけ', async () => {
    const id = await leftWithEdit();
    await open(left());
    const other = device.tab({ api: api() });
    await open(left(), other);
    const { seen } = leftover(other);
    expect(await library.takeOut(id, seen)).toBeNull();
    await device.idle();
    await other.takeOut(id, seen);
    await flush(library);
    await flush(other);
    expect(personalCopies()).toBe(1);
  });

  it('入れた後に元の残りを消せなければ、成功とは答えない。もう一度押しても、製品は 1 つだけ', async () => {
    const id = await leftWithEdit();
    library.close();
    let failing = false;
    const store = new Proxy(device.store, {
      get(target, name) {
        const value = Reflect.get(target, name) as unknown;
        if (typeof value !== 'function') return value;
        if (name !== 'update') return (value as () => unknown).bind(target);
        return (...args: Parameters<LibraryStore['update']>) =>
          failing && args[1] === household.id
            ? Promise.reject(new Error('full'))
            : target.update(...args);
      },
    }) as LibraryStore;
    library = device.tab({ api: api(), store });
    await open(left());
    failing = true;
    expect(await library.takeOut(id, leftover().seen)).toBe('not-kept');
    await device.idle();
    failing = false;
    expect(await library.takeOut(id, leftover().seen)).toBeNull();
    await flush(library);
    expect(library.state().leftovers).toEqual([]);
    expect(personalCopies()).toBe(1);
  });

  it('同じ変更を重ねて入れても、2 つのタブで入れても、製品と書類は 1 つだけ', async () => {
    const id = await leftWithEdit();
    await open(left());
    const other = device.tab({ api: api() });
    await open(left(), other);
    const { seen } = leftover(other);
    await Promise.all([
      library.takeOut(id, seen),
      library.takeOut(id, seen),
      other.takeOut(id, seen),
    ]);
    await flush(library);
    await flush(other);
    expect(personalCopies()).toBe(1);
    const [entry] = library.state().entries;
    expect(entry?.product.documents.map(({ name }) => name)).toEqual(['紙', '送る前の紙']);
    expect(mine.files.size).toBe(2);
  });
});

describe('鍵の入れ替えと重なる、オフラインの編集', () => {
  async function rekeyed(vault: OpenedVault, keyVersion: number): Promise<OpenedVault> {
    const { id, previous = [], ...before } = vault;
    shared.keyVersion = keyVersion;
    return { id, keyVersion, key: await newKey(), previous: [before, ...previous] };
  }

  it('送った応答が届かないまま 2 回入れ替わっても、同じ変更は 1 回だけ書く', async () => {
    await open();
    const editor = library.edit();
    shared.offline = true;
    mine.offline = true;
    expect(await editor.save(input({ name: '自分の製品' }))).toMatchObject({ status: 'saved' });
    await device.idle();
    const id = crypto.randomUUID();
    await shared.write(
      { ...account, vaults: [household] },
      id,
      1,
      JSON.stringify({ format: 1, name: '共有の製品', warranties: [], documents: [], editedAt: 1 }),
    );
    shared.offline = false;
    mine.offline = false;
    await flush(library);
    shared.lose('put');
    const shown = library.edit(id);
    await shown.save({ ...toInput(shown.start), model: 'RC-55K' });
    await device.idle();
    library.close();
    const third = await rekeyed(await rekeyed(household, 2), 3);
    await open({ ...account, vaults: [personal, third] });
    await flush(library);
    expect(shared.products.get(id)?.version).toBe(2);
    expect([...shared.writes.values()].filter((write) => write.productId === id)).toHaveLength(1);
    expect(library.state()).toMatchObject({ unsent: 0 });
  });

  it('外れたと言われた後に、入っていると分かれば、残していた変更を 1 回だけ送る', async () => {
    const id = await leftWithEdit();
    await open(left());
    expect(library.state().unsent).toBe(1);
    shared.offline = false;
    await open();
    await flush(library);
    expect(library.state()).toMatchObject({ unsent: 0, leftovers: [] });
    // 直した分と書類を足した分の 2 回。同じ送信は増えない
    expect(shared.products.get(id)?.version).toBe(4);
    expect(library.state().entries[0]?.product.documents).toHaveLength(2);
    expect(names(library)).toEqual(['共有の製品']);
    expect(personalCopies()).toBe(0);
  });
});
