// もう入っていない・見るだけになった・止めている保管庫と、前の鍵の記録 (docs/stage-5.md)。製品は架空のもの
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import type { Product } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryApi, ProductState } from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount, VaultAccess } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer, flush, input, names } from './support/library.ts';
import { jpeg } from './support/photos.ts';

const newKey = () => importVaultKey(generateVaultKey());
const OWNED: VaultAccess = {
  paused: false,
  canChange: true,
  isOwned: true,
  name: 'ふたり',
  people: [],
};
const jsonOf = (name: string, more: object = {}) =>
  JSON.stringify({ format: 1, name, warranties: [], documents: [], editedAt: 1, ...more });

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
    purge: (vaultId, ...rest) => serverOf(vaultId).api.purge(vaultId, ...rest),
    registerFile: (vaultId, ...rest) => serverOf(vaultId).api.registerFile(vaultId, ...rest),
    arrivedChunks: (id) => holding(id).api.arrivedChunks(id),
    putChunk: (id, ...rest) => holding(id).api.putChunk(id, ...rest),
    chunk: (id, ...rest) => holding(id).api.chunk(id, ...rest),
    removeFile: (id) => holding(id).api.removeFile(id),
  };
}

/** 共有の保管庫に、ほかの人が製品を置いた */
async function place(
  name: string,
  { vault = household, version = 1, id = crypto.randomUUID() } = {},
) {
  await shared.write({ ...account, vaults: [vault] }, id, version, jsonOf(name));
  return id;
}

async function open(next: LibraryAccount = account) {
  library.open(next);
  await library.sync();
  await device.idle();
}

const entryOf = (id: string) =>
  library.state().entries.find((entry) => entry.id === id) ?? expect.fail('製品がない');

async function edit(id: string, part: Parameters<typeof input>[0]) {
  const editor = library.edit(id);
  const saved = await editor.save({ ...toInput(editor.start), ...part });
  expect(saved).toMatchObject({ status: 'saved' });
}

const follow = (access: Partial<VaultAccess>) => {
  library.follow(new Map([[household.id, { ...OWNED, isOwned: false, ...access }]]));
};

/** 新しい鍵になり、端末に届いた。前の鍵も持ち続ける */
async function rekeyed({ keyVersion = 2, vault = household } = {}): Promise<OpenedVault> {
  const { id, previous = [], ...before } = vault;
  shared.keyVersion = keyVersion;
  return { id, keyVersion, key: await newKey(), previous: [before, ...previous] };
}

describe('もう入っていない保管庫', () => {
  const left = (): LibraryAccount => ({ ...account, vaults: [personal], ended: [household] });

  it('送っていない変更がなければ、控えもファイルも消し、鍵を消してよいと伝える', async () => {
    const id = await place('共有の製品');
    await open();
    expect(
      await library.addDocument(id, { type: 'other', name: '紙', pages: [jpeg()] }),
    ).toBeNull();
    await flush(library);
    expect(await library.placeOnDevice(id, true)).toBeNull();
    const calls = shared.lists.length;
    await open(left());
    expect(names(library)).toEqual([]);
    expect(device.forgotten).toEqual([household.id]);
    expect([...device.store.vaults.keys()]).toEqual([`hanako ${personal.id}`]);
    expect([device.store.files.size, device.store.placed.size]).toEqual([0, 0]);
    expect(shared.lists).toHaveLength(calls);
  });

  it('送っていない変更だけを残し、自分だけの保管庫に、この端末にある書類ごと入れられる', async () => {
    const [kept, other] = [await place('共有の製品'), await place('ほかの製品')];
    await open();
    expect(
      await library.addDocument(kept, { type: 'other', name: '送った紙', pages: [jpeg()] }),
    ).toBeNull();
    await flush(library);
    const [sent] = [...shared.files.keys()];
    shared.offline = true;
    await edit(kept, { model: 'RC-55K' });
    expect(
      await library.addDocument(kept, { type: 'other', name: '送る前の紙', pages: [jpeg()] }),
    ).toBeNull();
    await device.idle();
    // 送り終えた書類の控えは、もうこの端末にない
    await device.store.dropFiles({ accountId: 'hanako', vaultId: household.id }, [sent ?? '']);

    await open(left());
    expect(library.state()).toMatchObject({
      entries: [],
      unsent: 1,
      leftovers: [{ id: kept, vaultId: household.id, product: { name: '共有の製品' } }],
    });
    expect(device.store.held().map(({ id }) => id)).not.toContain(other);
    expect(device.forgotten).toEqual([]);

    const [leftover] = library.state().leftovers;
    expect(await library.takeOut(kept, 'ほかの印')).toBe('changed');
    expect(await library.takeOut(kept, leftover?.seen ?? '')).toBeNull();
    await flush(library);
    expect(library.state()).toMatchObject({
      ...{ unsent: 0, leftovers: [] },
      entries: [{ vaultId: personal.id, product: { name: '共有の製品', model: 'RC-55K' } }],
      lost: [{ product: '共有の製品', document: '送った紙' }],
    });
    const [entry] = library.state().entries;
    expect(entry?.id).not.toBe(kept);
    expect(entry?.product.documents.map(({ name }) => name)).toEqual(['送る前の紙']);
    expect(mine.files.size).toBe(1);
    expect([...mine.files.keys()]).not.toContain(sent);
    expect(shared.writes.size).toBe(1);
    expect(device.forgotten).toEqual([household.id]);
    expect(device.store.pending()).toEqual([]);
  });

  it.each([
    ['同じまま', false],
    ['すぐに開き直した', true],
  ])(
    '置き場所を作るのが遅れても、消した保管庫の置き場所は残らない (%s)',
    async (_name, reopens) => {
      await place('共有の製品');
      await open();
      const admit = device.store.admit.bind(device.store);
      const delayed = Promise.withResolvers<undefined>();
      const late = vi.spyOn(device.store, 'admit').mockImplementation(async (...args) => {
        await delayed.promise;
        return admit(...args);
      });
      library.open(left());
      await library.sync();
      if (reopens) library.open({ ...account, vaults: [personal] });
      delayed.resolve(undefined);
      await device.idle();
      await vi.waitFor(() => {
        expect(late).toHaveBeenCalled();
        expect([...device.store.vaults.keys()]).toEqual([`hanako ${personal.id}`]);
      });
    },
  );

  it('捨てると決めたら、その変更だけを消す。決め終わるまで、鍵は消さない', async () => {
    const ids = [await place('一つ目'), await place('二つ目')];
    await open();
    shared.offline = true;
    for (const id of ids) await edit(id, { model: 'RC-55K' });
    await open(left());
    const [first, second] = library.state().leftovers;
    if (!first || !second) return expect.fail('残っていない');
    expect(await library.dropLeftover(first.id, first.seen)).toBeNull();
    await device.idle();
    expect(library.state().leftovers).toEqual([second]);
    expect(device.forgotten).toEqual([]);
    expect(await library.dropLeftover(second.id, second.seen)).toBeNull();
    await device.idle();
    expect(device.forgotten).toEqual([household.id]);
  });

  it('消す変更だけが残っていたら、聞かずに片付ける', async () => {
    const id = await place('共有の製品');
    await open();
    shared.offline = true;
    expect(await library.remove(entryOf(id))).toBeNull();
    await open(left());
    expect(library.state()).toMatchObject({ unsent: 0, leftovers: [] });
    expect(device.forgotten).toEqual([household.id]);
  });

  it('覚えない端末でも、メモリにある変更を失わない', async () => {
    const id = await place('共有の製品');
    await open({ ...account, remembered: false });
    shared.offline = true;
    await edit(id, { model: 'RC-55K' });
    await open({ ...left(), remembered: false });
    const [leftover] = library.state().leftovers;
    expect(await library.takeOut(id, leftover?.seen ?? '')).toBeNull();
    await flush(library);
    expect(library.state().entries).toMatchObject([{ product: { model: 'RC-55K' } }]);
    expect(device.forgotten).toEqual([household.id]);
  });
});

describe('「見るだけ」に下げられた', () => {
  it('送信待ちを、黙って消さずに脇に置く。自分だけの保管庫に入れるか、戻ったら送り直せる', async () => {
    const ids = [await place('一つ目'), await place('二つ目')] as const;
    await open();
    shared.offline = true;
    for (const id of ids) await edit(id, { model: 'RC-55K' });
    shared.offline = false;
    shared.fail('put', 'view-only');
    shared.fail('put', 'view-only');
    await library.sync();
    await device.idle();
    expect(device.asked).toBe(1);
    const seen = ids.map((id) => {
      const { waiting } = entryOf(id);
      expect(waiting).toMatchObject({ step: 'refused', reason: 'view-only' });
      return waiting?.step === 'refused' ? waiting.seen : '';
    });
    expect(await library.takeOut(ids[0], seen[0] ?? '')).toBeNull();
    expect(await library.retry(ids[1], seen[1] ?? '')).toBeNull();
    await flush(library);
    expect(entryOf(ids[0]).product.model).toBeUndefined();
    expect(entryOf(ids[1])).toMatchObject({ waiting: null, product: { model: 'RC-55K' } });
    expect(mine.products.size).toBe(1);
  });

  it('写真を送る途中で「入っていない」と断られたら、様子を聞き直す', async () => {
    const id = await place('共有の製品');
    await open();
    const { asked } = device;
    shared.fail('registerFile', 'closed');
    await library.addDocument(id, { type: 'other', name: '紙', pages: [jpeg()] });
    await device.idle();
    expect(device.asked).toBeGreaterThan(asked);
  });

  it('写真を送る途中で断られても、同じく脇に置く', async () => {
    const id = await place('共有の製品');
    await open();
    shared.fail('registerFile', 'view-only');
    expect(
      await library.addDocument(id, { type: 'other', name: '紙', pages: [jpeg()] }),
    ).toBeNull();
    await device.idle();
    expect(entryOf(id).waiting).toMatchObject({ step: 'refused', reason: 'view-only' });
  });

  it('説明書を取りに行かない。取ってきても、書けない', async () => {
    const manual = { status: 'found', url: 'https://manuals.example.com/a.pdf' };
    await shared.write(
      { ...account, vaults: [household] },
      crypto.randomUUID(),
      1,
      jsonOf('共有の製品', { manual: { ...manual, documentId: crypto.randomUUID() } }),
    );
    follow({ canChange: false });
    await open();
    expect(mine.fetched).toEqual([]);
  });
});

describe('確かめ直しを待つ', () => {
  it('受け取りも送りもせず、直したものを貯める。済んだら続きを送る', async () => {
    const id = await place('共有の製品');
    await open();
    follow({ paused: true });
    const [lists, sent] = [shared.lists.length, shared.sent.length];
    await edit(id, { model: 'RC-55K' });
    await flush(library);
    expect([shared.lists.length, shared.sent.length]).toEqual([lists, sent]);
    expect(library.state()).toMatchObject({ unsent: 1, problem: null, status: 'open' });
    // 止めているのは、その保管庫だけ
    expect(await library.edit().save(input({ name: '自分の製品' }))).toMatchObject({
      status: 'saved',
    });
    await device.idle();
    expect(mine.products.size).toBe(1);
    follow({});
    await device.idle();
    expect(library.state().unsent).toBe(0);
    expect(shared.products.get(id)?.version).toBe(2);
  });
});

describe('前の鍵の記録', () => {
  it('新しい鍵になった記録に、前の鍵の記録が届いても使わない', async () => {
    const next = await rekeyed();
    const id = await place('新しい鍵の製品', { vault: next });
    const old = await place('まだ前の鍵の製品');
    await open({ ...account, vaults: [personal, next] });
    expect(names(library)).toEqual(['まだ前の鍵の製品', '新しい鍵の製品']);
    await place('外した人が偽った製品', { id, version: 2 });
    await library.sync();
    expect(entryOf(id)).toMatchObject({ locked: 'unread', product: { name: '新しい鍵の製品' } });
    expect(entryOf(old).locked).toBeNull();
  });

  it('世代だけを上げられても、前の鍵の記録に戻さない。新しい鍵が届いた後は、選んでもらう', async () => {
    const next = await rekeyed();
    const id = await place('前の鍵の製品');
    const before = new Map<string, ProductState>(shared.products);
    await place('新しい鍵の製品', { id, version: 2, vault: next });
    await open({ ...account, vaults: [personal, next] });
    shared.rollBack(before);
    const asked = device.asked;
    expect(await library.sync()).toBe('vault-key-changed');
    expect(device.asked).toBeGreaterThan(asked);
    expect(entryOf(id).product.name).toBe('新しい鍵の製品');
    expect(shared.sent).toEqual([]);
    const latest = await rekeyed({ keyVersion: 2001, vault: next });
    await open({ ...account, vaults: [personal, latest] });
    expect(entryOf(id).waiting).toMatchObject({
      ...{ step: 'choose', origin: 'server' },
      theirs: { name: '前の鍵の製品' },
      mine: { name: '新しい鍵の製品' },
    });
  });

  const versions = () =>
    [...shared.products.values()].map((state) =>
      state.record === null ? null : [state.keyVersion, state.version],
    );

  it('オーナーの端末が、同じ中身のまま書き直す。直した日時も、消した日時も変えない', async () => {
    const [id, gone] = [await place('共有の製品'), await place('消した製品')];
    await open();
    expect(await library.remove(entryOf(gone))).toBeNull();
    await flush(library);
    const before = shared.products.get(gone);
    const deletedAt = before?.record ? before.deletedAt : null;
    shared.time += 1000;
    const next = await rekeyed();
    follow({});
    await open({ ...account, vaults: [personal, next] });
    // オーナーでなければ、書き直さない
    expect(versions()).toEqual([
      [1, 1],
      [1, 2],
    ]);
    follow({ isOwned: true });
    await device.idle();
    expect(versions()).toEqual([
      [2, 2],
      [2, 3],
    ]);
    expect((entryOf(id).product as Product).editedAt).toBe(1);
    expect(entryOf(id)).toMatchObject({ waiting: null, locked: null });
    expect(shared.products.get(gone)).toMatchObject({ deletedAt });
    const sent = shared.sent.length;
    await flush(library);
    expect(shared.sent).toHaveLength(sent);
  });

  it('書き直しの途中でもう一度入れ替わっても、読めて、続きを書き直す', async () => {
    for (const name of ['一つ目', '二つ目', '三つ目']) await place(name);
    follow({ isOwned: true });
    const second = await rekeyed();
    shared.before = (method) => {
      if (method === 'put' && shared.sent.length === 1) shared.offline = true;
    };
    await open({ ...account, vaults: [personal, second] });
    [shared.before, shared.offline] = [null, false];
    expect(versions().filter((found) => found?.[0] === 2)).toHaveLength(1);
    const third = await rekeyed({ keyVersion: 3, vault: second });
    await open({ ...account, vaults: [personal, third] });
    expect(names(library)).toHaveLength(3);
    expect(versions().map((found) => found?.[0])).toEqual([3, 3, 3]);
  });

  it('1 日に 100 個まで。次の日に続きを書き直す', async () => {
    for (let count = 0; count < 103; count += 1) await place(`製品${String(count)}`);
    follow({ isOwned: true });
    const next = await rekeyed();
    await open({ ...account, vaults: [personal, next] });
    expect(shared.sent).toHaveLength(100);
    // 開き直しても、その日の分は増えない
    library.close();
    library = device.tab({ api: api() });
    follow({ isOwned: true });
    await open({ ...account, vaults: [personal, next] });
    expect(shared.sent).toHaveLength(100);
    [mine.time, shared.time] = [mine.time + 86_400_000, shared.time + 86_400_000];
    await library.sync();
    await device.idle();
    expect(shared.sent).toHaveLength(103);
  });

  it('1 日の数は、保管庫のすべてを合わせて数える', async () => {
    const { store } = device;
    const place = (vaultId: string) => ({ accountId: 'hanako', vaultId });
    await open();
    expect(await store.takeRenewal(place(personal.id), 1, 2)).toBe(true);
    expect(await store.takeRenewal(place(household.id), 1, 2)).toBe(true);
    expect(await store.takeRenewal(place(household.id), 1, 2)).toBe(false);
    expect(await store.takeRenewal(place(personal.id), 2, 2)).toBe(true);
  });

  it('書き直しとほかの人の編集が重なっても、どちらの端末でも、聞かずにまとまる', async () => {
    const id = await place('共有の製品');
    const next = await rekeyed();
    const after = { ...account, vaults: [personal, next] };
    const other = new FakeDevice(mine, ['hanako']);
    const second = other.tab({ api: api() });
    second.open(after);
    await second.sync();
    shared.offline = true;
    const editor = second.edit(id);
    await editor.save({ ...toInput(editor.start), model: 'RC-55K' });
    shared.offline = false;
    follow({ isOwned: true });
    await open(after);
    expect(shared.products.get(id)?.version).toBe(2);
    await second.sync();
    await other.idle();
    expect(second.state()).toMatchObject({ unsent: 0, entries: [{ waiting: null }] });
    await library.sync();
    expect(entryOf(id)).toMatchObject({ waiting: null, product: { model: 'RC-55K' } });
  });

  it('書き直しがすべて終わった後でも、前の鍵の送信待ちだけを持つ端末が、続きを 1 回だけ送る', async () => {
    const id = await place('共有の製品');
    await open();
    shared.offline = true;
    await edit(id, { model: 'RC-55K' });
    library.close();
    shared.offline = false;
    const next = await rekeyed();
    const after = { ...account, vaults: [personal, next] };
    const owner = new FakeDevice(mine, ['hanako']);
    const renewing = owner.tab({ api: api() });
    renewing.follow(new Map([[household.id, OWNED]]));
    renewing.open(after);
    await renewing.sync();
    await owner.idle();
    expect(shared.products.get(id)).toMatchObject({ keyVersion: 2, version: 2 });
    const sent = shared.writes.size;
    await open(after);
    expect(shared.writes.size).toBe(sent + 1);
    expect(entryOf(id)).toMatchObject({ waiting: null, product: { model: 'RC-55K' } });
  });
});
