// 移された記録の、送っていない変更を壊しにいく側 (docs/stage-5.md の「保管庫の間で移す」)。人と製品は架空のもの
import { decryptRecord, generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import type { Product } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LibraryApi, ProductState } from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import { recordVault } from '../src/contexts/library/application/records.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';
import type { Library, LibraryAccount, VaultAccess } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer, input, text } from './support/library.ts';
import { jpeg } from './support/photos.ts';

const person = (accountId: string, name: string, isSelf = false) => ({
  ...{ accountId, name, isSelf, isOwner: isSelf, canChange: true, joinedAt: 1 },
});
const HANAKO = person('hanako', 'はなこ', true);
const TARO = person('taro', 'たろう');
const UMI = person('umi', 'うみ');
const accessTo = (name: string, people = [HANAKO, TARO]): VaultAccess => ({
  ...{ paused: false, canChange: true, isOwned: true, name, people },
});

let mine: FakeLibraryServer;
let shared: FakeLibraryServer;
let other: FakeLibraryServer;
let personal: OpenedVault;
let household: OpenedVault;
let club: OpenedVault;
let account: LibraryAccount;

const newVault = async (): Promise<OpenedVault> => ({
  id: crypto.randomUUID(),
  keyVersion: 1,
  key: await importVaultKey(generateVaultKey()),
});

const serverOf = (vaultId: string) =>
  vaultId === household.id ? shared : vaultId === club.id ? other : mine;

function api(): LibraryApi {
  const holding = (id: string) => [shared, other].find(({ files }) => files.has(id)) ?? mine;
  return {
    ...mine.api,
    list: (vaultId, ...rest) => serverOf(vaultId).api.list(vaultId, ...rest),
    put: (vaultId, ...rest) => serverOf(vaultId).api.put(vaultId, ...rest),
    move: (vaultId, ...rest) => serverOf(vaultId).api.move(vaultId, ...rest),
    registerFile: (vaultId, ...rest) => serverOf(vaultId).api.registerFile(vaultId, ...rest),
    arrivedChunks: (id) => holding(id).api.arrivedChunks(id),
    putChunk: (id, ...rest) => holding(id).api.putChunk(id, ...rest),
    chunk: (id, ...rest) => holding(id).api.chunk(id, ...rest),
    removeFile: (id) => holding(id).api.removeFile(id),
  };
}

beforeEach(async () => {
  [mine, shared, other] = [
    new FakeLibraryServer(),
    new FakeLibraryServer(),
    new FakeLibraryServer(),
  ];
  for (const server of [mine, shared, other]) server.destination = serverOf;
  [personal, household, club] = [await newVault(), await newVault(), await newVault()];
  account = { accountId: 'hanako', remembered: true, vaults: [personal, household, club] };
});

const everyAccess = (town = [HANAKO, TARO], home = [HANAKO, TARO]) =>
  new Map([
    [household.id, accessTo('みどり家', home)],
    [club.id, accessTo('町内会', town)],
  ]);

interface Phone {
  readonly device: FakeDevice;
  readonly library: Library;
}

async function tabOn(device: FakeDevice, access = everyAccess()): Promise<Phone> {
  const library = device.tab({ api: api() });
  library.follow(access);
  library.open(account);
  await library.sync();
  await device.idle();
  return { device, library };
}

const phone = (access = everyAccess()) => tabOn(new FakeDevice(mine, ['hanako']), access);

const jsonOf = (name: string, more: object = {}) =>
  JSON.stringify({ format: 1, name, warranties: [], documents: [], editedAt: 1, ...more });

async function place(vault: OpenedVault, json: string) {
  const id = crypto.randomUUID();
  await serverOf(vault.id).write({ ...account, vaults: [vault] }, id, 1, json);
  return id;
}

const NAME = '架空の炊飯器';

function find(library: Library, name = NAME): ProductEntry {
  const entry = library.state().entries.find(({ product }) => product.name === name);
  return entry ?? expect.fail(`${name} がない`);
}

async function edit(library: Library, part: Parameters<typeof input>[0], id = find(library).id) {
  const editor = library.edit(id);
  const saved = await editor.save({ ...toInput(editor.start), ...part });
  expect(saved.status).toBe('saved');
}

const live = (server: FakeLibraryServer) =>
  [...server.products.values()].filter(({ record }) => record !== null);

async function productOn(vault: OpenedVault): Promise<Product> {
  const [state, ...rest] = live(serverOf(vault.id));
  expect(rest).toEqual([]);
  return JSON.parse(await plainOf(vault, state ?? expect.fail('記録がない'))) as Product;
}

async function plainOf(vault: OpenedVault, state: ProductState): Promise<string> {
  if (state.record === null) return expect.fail('記録がない');
  const { key } = await recordVault(vault);
  const { id, version, keyVersion } = state;
  const context = { vault: vault.id, type: 'product', id, version, keyVersion } as const;
  return text(await decryptRecord(key, context, state.record));
}

const offline = (value: boolean) => {
  for (const server of [mine, shared, other]) server.offline = value;
};

const back = async ({ library, device }: Phone) => {
  await library.sync({ resend: true });
  await device.idle();
};

async function moveAlong({ library, device }: Phone, ...targets: OpenedVault[]) {
  for (const to of targets) {
    await library.sync({ fresh: true });
    await device.idle();
    expect(await library.move(find(library), to.id)).toBeNull();
    await device.idle();
  }
}

/** つながらない間に直した端末と、その間に移した端末 */
async function crossed(
  from: OpenedVault,
  targets: OpenedVault[],
  offlineWork: (at: Phone) => Promise<void> = ({ library }) => edit(library, { model: 'RC-9' }),
  access = everyAccess(),
) {
  const id = await place(from, jsonOf(NAME, { note: '元のメモ' }));
  const away = await phone(access);
  const near = await phone(access);
  offline(true);
  await offlineWork(away);
  await away.device.idle();
  offline(false);
  await moveAlong(near, ...targets);
  return { id, away, near };
}

const addPhoto = async ({ library }: Phone) => {
  const added = await library.addDocument(find(library).id, {
    ...{ type: 'warranty', name: '保証書', pages: [jpeg()] },
  });
  expect(added).toBeNull();
};

/** 移した先を確かめるように出ていれば、本人が入れる */
async function confirmMove({ library, device }: Phone) {
  const { id, waiting } =
    library.state().entries.find((entry) => entry.waiting) ?? expect.fail('変更が消えた');
  expect(waiting).toMatchObject({ step: 'moved', how: 'confirm' });
  expect(await library.followMove(id, waiting?.seen ?? '')).toBeNull();
  await device.idle();
}

describe('続けて移された記録', () => {
  it('2 回移されても、写真付きの変更は、確かめた後、最後の移した先に 1 つだけ入る', async () => {
    const { away } = await crossed(household, [personal, club], async (at) => {
      await edit(at.library, { model: 'RC-9' });
      await addPhoto(at);
    });
    await back(away);
    // 1 回目の移した先 (自分だけ) からは、町内会の人は見られないので、確かめる
    expect([other.sent, [...other.putChunks]]).toEqual([[], []]);
    await confirmMove(away);
    await back(away);
    expect(away.library.state()).toMatchObject({ unsent: 0, lost: [] });
    expect(await productOn(club)).toMatchObject({ model: 'RC-9', note: '元のメモ' });
    expect([live(mine).length, live(shared).length]).toEqual([0, 0]);
    expect([mine.files.size, shared.files.size, other.files.size]).toEqual([0, 0, 1]);
    expect(away.device.store.outbox.size).toBe(0);
  });

  it('元の保管庫へ戻されても、まとめて 1 つになる', async () => {
    const { away } = await crossed(household, [personal, household]);
    await back(away);
    await confirmMove(away);
    await back(away);
    expect(away.library.state().unsent).toBe(0);
    expect(await productOn(household)).toMatchObject({ model: 'RC-9' });
    expect(live(mine)).toEqual([]);
  });

  it('2 回目の移した先に、元で見られない人がいれば、確かめるまで何も送らない', async () => {
    const strangers = everyAccess([HANAKO, UMI]);
    const { away } = await crossed(
      household,
      [personal, club],
      async (at) => {
        await edit(at.library, { model: 'RC-9' });
        await addPhoto(at);
      },
      strangers,
    );
    await back(away);
    await back(away);
    expect(find(away.library).waiting).toMatchObject({ step: 'moved', how: 'confirm' });
    expect([other.sent, [...other.putChunks]]).toEqual([[], []]);
    expect(away.library.state().unsent).toBe(1);
  });

  it('移した先で完全に消されていても、変更は黙って消えない', async () => {
    const { away, near } = await crossed(household, [personal]);
    await near.library.sync({ fresh: true });
    await near.device.idle();
    const [state] = live(mine);
    mine.place({
      ...{ id: state?.id ?? '', version: 2, changedAt: mine.time, record: null },
    });
    await back(away);
    await back(away);
    expect(away.library.state().unsent).toBe(1);
    expect(find(away.library).waiting).toMatchObject({ step: 'gone' });
    expect(find(away.library).product.model).toBe('RC-9');
  });
});

describe('送った結果が分からない変更', () => {
  it('書けていなかったものは、移した先に入る', async () => {
    const id = await place(household, jsonOf(NAME));
    const [away, near] = [await phone(), await phone()];
    shared.fail('put');
    await edit(away.library, { model: 'RC-9' });
    await away.device.idle();
    await moveAlong(near, personal);
    await back(away);
    await away.device.retry();
    await back(away);
    expect(away.library.state().unsent).toBe(0);
    expect(await productOn(personal)).toMatchObject({ model: 'RC-9' });
    expect(shared.products.get(id)?.record).toBeNull();
  });

  it('書けていた分の後に直した分も、移した先に入る', async () => {
    await place(household, jsonOf(NAME));
    const [away, near] = [await phone(), await phone()];
    shared.lose('put');
    await edit(away.library, { model: 'RC-9' });
    await away.device.idle();
    offline(true);
    await edit(away.library, { note: '後から書いた' });
    await away.device.idle();
    offline(false);
    await moveAlong(near, personal);
    await back(away);
    await away.device.retry();
    await back(away);
    expect(away.library.state().unsent).toBe(0);
    expect(await productOn(personal)).toMatchObject({ model: 'RC-9', note: '後から書いた' });
  });

  it('時計が 90 日より進んでいても、黙って捨てずに、移した先で選んでもらう', async () => {
    await place(household, jsonOf(NAME));
    const [away, near] = [await phone(), await phone()];
    shared.fail('put');
    await edit(away.library, { model: 'RC-9' });
    await away.device.idle();
    await moveAlong(near, personal);
    away.device.skew = 120 * 24 * 60 * 60_000;
    await back(away);
    await back(away);
    expect(find(away.library)).toMatchObject({
      ...{ vaultId: personal.id, waiting: { step: 'choose' } },
    });
    expect(find(away.library).product.model).toBe('RC-9');
  });
});

describe('移した先の、別の送信待ち', () => {
  it('両方の変更が残り、先のものを送ってから重ねる', async () => {
    const { id, away } = await crossed(personal, [household]);
    await back(away);
    const moved = () =>
      away.library.state().entries.find((entry) => entry.vaultId === household.id) ?? expect.fail();
    const pending = () => away.library.state().entries.find((entry) => entry.id === id);
    expect(pending()?.waiting).toMatchObject({ how: 'confirm' });
    shared.offline = true;
    await edit(away.library, { note: '移した先で書いた' }, moved().id);
    await away.device.idle();
    const seen = pending()?.waiting?.seen ?? '';
    expect(await away.library.followMove(id, seen)).toBe('changed');
    expect(away.device.store.outbox.size).toBe(2);
    shared.offline = false;
    await back(away);
    await away.device.retry();
    const after = pending()?.waiting ?? expect.fail('先の変更が消えた');
    expect(await away.library.followMove(id, after.seen)).toBeNull();
    await away.device.idle();
    await back(away);
    expect(away.library.state().unsent).toBe(0);
    expect(await productOn(household)).toMatchObject({ model: 'RC-9', note: '移した先で書いた' });
  });
});

describe('移している途中の編集', () => {
  it('移している間に直したものと足した写真は、移した先に入る', async () => {
    await place(household, jsonOf(NAME));
    const at = await phone();
    const reached = Promise.withResolvers<undefined>();
    const released = Promise.withResolvers<undefined>();
    const edited = Promise.withResolvers<undefined>();
    // 移すのが届くまで、直した分の送信は、サーバーに届かない
    shared.before = (method) => {
      if (method === 'move') {
        reached.resolve(undefined);
        return released.promise;
      }
      return method === 'put' || method === 'registerFile' ? edited.promise : undefined;
    };
    const moving = at.library.move(find(at.library), personal.id);
    await reached.promise;
    await edit(at.library, { model: 'RC-9' });
    await addPhoto(at);
    released.resolve(undefined);
    expect(await moving).toBeNull();
    edited.resolve(undefined);
    await at.device.idle();
    await back(at);
    await at.device.retry();
    await back(at);
    expect(at.library.state()).toMatchObject({ unsent: 0, lost: [] });
    const product = await productOn(personal);
    expect([product.model, product.documents.length]).toEqual(['RC-9', 1]);
    expect(live(shared)).toEqual([]);
    expect([mine.files.size, shared.files.size]).toEqual([1, 0]);
  });
});

describe('途中で閉じる・2 つのタブ', () => {
  it('付け替える前に閉じても、開き直せば、写真ごと移した先に入る', async () => {
    const { away } = await crossed(household, [personal], async (at) => {
      await edit(at.library, { model: 'RC-9' });
      await addPhoto(at);
    });
    const real = away.device.store.transfer.bind(away.device.store);
    away.device.store.transfer = () => Promise.reject(new Error('closed'));
    await back(away);
    expect(away.device.store.outbox.size).toBe(1);
    away.device.store.transfer = real;
    const reopened = await tabOn(away.device);
    await back(reopened);
    expect(reopened.library.state()).toMatchObject({ unsent: 0, lost: [] });
    expect(await productOn(personal)).toMatchObject({ model: 'RC-9' });
    expect([mine.files.size, shared.files.size]).toEqual([1, 0]);
  });

  it('2 つのタブが同時に付け替えても、記録と写真は 1 つずつ', async () => {
    const { away } = await crossed(household, [personal], async (at) => {
      await edit(at.library, { model: 'RC-9' });
      await addPhoto(at);
    });
    const second = away.device.tab({ api: api() });
    second.follow(everyAccess());
    second.open(account);
    await Promise.all([away.library.sync({ resend: true }), second.sync({ resend: true })]);
    await away.device.idle();
    await back(away);
    expect(away.library.state()).toMatchObject({ unsent: 0, lost: [] });
    const product = await productOn(personal);
    expect([product.model, product.documents.length]).toEqual(['RC-9', 1]);
    expect(mine.files.size).toBe(1);
    expect(mine.sent).toHaveLength(1);
  });
});

describe('おかしなサーバーが返す移した先', () => {
  /** 送信待ちを持つ端末に、移した印だけを置く */
  async function lied(movedTo: (id: string) => { vaultId: string; productId: string }) {
    const id = await place(household, jsonOf(NAME));
    const away = await phone();
    offline(true);
    await edit(away.library, { model: 'RC-9' });
    await away.device.idle();
    offline(false);
    const mark = (server: FakeLibraryServer, at: string, to: object) => {
      server.place({
        ...{ id: at, version: 2, changedAt: server.time, record: null, movedTo: to },
      });
    };
    mark(shared, id, movedTo(id));
    return { id, away, mark };
  }
  const kept = ({ library, device }: Phone) => {
    expect(device.store.outbox.size).toBe(1);
    expect(library.state().entries.map(({ product }) => product.model)).toContain('RC-9');
    // 元の保管庫へ、結果を確かめる送り直しはしてよい
    expect([mine.sent, other.sent]).toEqual([[], []]);
  };

  it('知らない保管庫なら、送らずに残して、本人に決めてもらう', async () => {
    const { away } = await lied(() => ({
      ...{ vaultId: crypto.randomUUID(), productId: crypto.randomUUID() },
    }));
    await back(away);
    kept(away);
    expect(find(away.library).waiting).toMatchObject({ how: 'lost' });
  });

  it('自分自身を指しても、止まって、変更は残る', async () => {
    const { away } = await lied((id) => ({ vaultId: household.id, productId: id }));
    await back(away);
    kept(away);
  });

  it('2 つの保管庫を行き来する輪になっていても、付け替えを繰り返さない', async () => {
    const there = crypto.randomUUID();
    const { id, away, mark } = await lied(() => ({ vaultId: club.id, productId: there }));
    mark(other, there, { vaultId: household.id, productId: id });
    let transfers = 0;
    const real = away.device.store.transfer.bind(away.device.store);
    // 繰り返し続けるときに、テストが終わらなくならないように、20 回で止める
    away.device.store.transfer = (...args) =>
      (transfers += 1) > 20 ? Promise.reject(new Error('loop')) : real(...args);
    await back(away);
    expect(transfers).toBeLessThanOrEqual(2);
    expect(away.library.state().entries.map(({ product }) => product.model)).toContain('RC-9');
    expect(away.device.store.outbox.size).toBe(1);
  });
});
