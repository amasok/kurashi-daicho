// 記録を別の保管庫へ移すことと、移された記録の送信待ち (docs/stage-5.md)。製品と人は架空のもの
import { decryptRecord, generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import type { Product } from '@torisetsu/domain/library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { httpClient } from '../src/contexts/identity/infrastructure/http.ts';
import type { LibraryApi, ProductState } from '../src/contexts/library/application/ports.ts';
import { type ProductInput, toInput } from '../src/contexts/library/application/product-input.ts';
import { recordVault } from '../src/contexts/library/application/records.ts';
import { libraryApi, libraryError } from '../src/contexts/library/infrastructure/library-api.ts';
import { movedNoteText } from '../src/contexts/library/ui/messages.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';
import type { Library, LibraryAccount, VaultAccess } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer, flush, input, names, text } from './support/library.ts';
import { jpeg } from './support/photos.ts';

const HOME = 'みどり家';
const person = (accountId: string, name: string, isSelf = false) => ({
  ...{ accountId, name, isSelf, isOwner: isSelf, canChange: true, joinedAt: 1 },
});
const HANAKO = person('hanako', 'はなこ', true);
const TARO = person('taro', 'たろう');
const UMI = person('umi', 'うみ');
const accessTo = (more: Partial<VaultAccess> = {}): VaultAccess => ({
  ...{ paused: false, canChange: true, isOwned: true, name: HOME, people: [HANAKO, TARO] },
  ...more,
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
    purge: (vaultId, ...rest) => serverOf(vaultId).api.purge(vaultId, ...rest),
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

const everyAccess = (home: Partial<VaultAccess> = {}, town: Partial<VaultAccess> = {}) =>
  new Map([
    [household.id, accessTo(home)],
    [club.id, accessTo({ name: '町内会', ...town })],
  ]);

interface Phone {
  readonly device: FakeDevice;
  readonly library: Library;
}

async function phone({
  vaults = account.vaults,
  remembered = true,
  access = everyAccess(),
}: Partial<Pick<LibraryAccount, 'vaults' | 'remembered'>> & {
  access?: ReadonlyMap<string, VaultAccess>;
} = {}): Promise<Phone> {
  const device = new FakeDevice(mine, ['hanako']);
  const library = device.tab({ api: api() });
  library.follow(access);
  library.open({ ...account, vaults, remembered });
  await library.sync();
  await device.idle();
  return { device, library };
}

/** 決まりに合う記録。画面が知らない項目も持てる */
const jsonOf = (name: string, more: object = {}) =>
  JSON.stringify({ format: 1, name, warranties: [], documents: [], editedAt: 1, ...more });

async function place(vault: OpenedVault, json: string, version = 1, id = crypto.randomUUID()) {
  await serverOf(vault.id).write({ ...account, vaults: [vault] }, id, version, json);
  return id;
}

function find(library: Library, name: string): ProductEntry {
  const entry = library.state().entries.find(({ product }) => product.name === name);
  return entry ?? expect.fail(`${name} がない`);
}

async function edit(library: Library, name: string, part: Parameters<typeof input>[0]) {
  const editor = library.edit(find(library, name).id);
  const saved = await editor.save({ ...toInput(editor.start), ...part });
  expect(saved.status).toBe('saved');
}

const live = (server: FakeLibraryServer) =>
  [...server.products.values()].filter(({ record }) => record !== null);

/** サーバーにある記録の、平文 */
async function plainOf(vault: OpenedVault, state: ProductState): Promise<string> {
  if (state.record === null) return expect.fail('記録がない');
  const { key } = await recordVault(vault);
  const { id, version, keyVersion } = state;
  const context = { vault: vault.id, type: 'product', id, version, keyVersion } as const;
  return text(await decryptRecord(key, context, state.record));
}

const addPhoto = (library: Library, id: string) =>
  library.addDocument(id, { type: 'warranty', name: '保証書', pages: [jpeg()] });

describe('移す', () => {
  it('平文を変えずに、移した先の鍵で版 1 にする。知らない項目・手放した記録・支払い・更新の記録・消した書類も残る', async () => {
    const json = jsonOf('架空の炊飯器', {
      disposedOn: '2026-10-01',
      disposal: { how: 'sold', amount: 5000 },
      payments: [
        { id: crypto.randomUUID(), name: '月額', months: 1, since: '2026-01-01', mystery: 1 },
      ],
      history: [{ id: crypto.randomUUID(), kind: 'price', on: '2026-02-01', amount: 500 }],
      documents: [
        {
          id: crypto.randomUUID(),
          type: 'manual',
          name: '説明書',
          deletedAt: 5,
          files: [
            { id: crypto.randomUUID(), key: 'A'.repeat(43), type: 'pdf', size: 10, pages: 1 },
          ],
        },
      ],
      futureField: { keep: ['この画面が', '知らないもの'] },
    });
    const id = await place(personal, json);
    const { library, device } = await phone();
    expect(await library.move(find(library, '架空の炊飯器'), household.id)).toBeNull();
    await device.idle();
    const [arrived, ...rest] = live(shared);
    expect(rest).toEqual([]);
    expect(arrived).toMatchObject({ version: 1 });
    expect(await plainOf(household, arrived ?? expect.fail())).toBe(json);
    expect(live(mine)).toEqual([]);
    expect(arrived?.id).not.toBe(id);
    expect(library.state().entries.map((entry) => entry.vaultId)).toEqual([household.id]);
    expect(library.state().movedIds.get(id)).toBe(arrived?.id);
    // 自分だけの保管庫からは、知らせない
    expect(mine.moves[0]?.event).toBeNull();
    expect(device.told).toEqual([]);
  });

  it('共有から移すと、移した人と記録の名前を、元の保管庫に知らせる', async () => {
    await place(household, jsonOf('架空の車', { nickname: '通勤の車' }));
    const { library, device } = await phone();
    expect(await library.move(find(library, '架空の車'), personal.id)).toBeNull();
    expect(device.told).toEqual([{ vaultId: household.id, name: 'はなこ', title: '通勤の車' }]);
    expect(shared.moves[0]?.event).toMatchObject({ keyVersion: 1 });
  });

  it('送っていない変更は、先に送ってから移す', async () => {
    await place(personal, jsonOf('架空の炊飯器'));
    const { library, device } = await phone();
    mine.offline = true;
    await edit(library, '架空の炊飯器', { model: 'RC-1' });
    await device.idle();
    expect(await library.move(find(library, '架空の炊飯器'), household.id)).toBe('unsent');
    expect(live(shared)).toEqual([]);
    mine.offline = false;
    expect(await library.move(find(library, '架空の炊飯器'), household.id)).toBeNull();
    expect(await plainOf(household, live(shared)[0] ?? expect.fail())).toContain('RC-1');
  });

  it.each(['fail', 'lose'] as const)(
    '応答が届かなくても、記録は必ず 1 つだけ残る: %s',
    async (how) => {
      await place(personal, jsonOf('架空の炊飯器'));
      const { library, device } = await phone();
      mine[how]('move');
      const problem = await library.move(find(library, '架空の炊飯器'), household.id);
      // 移せていたかどうかは、受け取り直して分かる
      expect(problem).toBe(how === 'fail' ? 'unreachable' : null);
      await device.idle();
      expect(live(mine).length + live(shared).length).toBe(1);
      expect(names(library)).toEqual(['架空の炊飯器']);
    },
  );

  it('受け取り直しもできなければ、もう一度押したときに、同じ移した先へ送り直す', async () => {
    await place(personal, jsonOf('架空の炊飯器'));
    const { library, device } = await phone();
    const entry = find(library, '架空の炊飯器');
    mine.lose('move');
    mine.fail('list');
    expect(await library.move(entry, household.id)).toBe('unreachable');
    expect(await library.move(entry, household.id)).toBeNull();
    await device.idle();
    expect([mine.moves.length, live(shared).length, live(mine).length]).toEqual([1, 1, 0]);
    expect(names(library)).toEqual(['架空の炊飯器']);
    // 2 回目に作った暗号文は、サーバーにない。受け取ったものを使うので、同期した後も直せる
    await library.sync({ fresh: true });
    await device.idle();
    expect(find(library, '架空の炊飯器').locked).toBeNull();
    await edit(library, '架空の炊飯器', { model: 'RC-3' });
    await flush(library);
    expect(await plainOf(household, live(shared)[0] ?? expect.fail())).toContain('RC-3');
  });

  it('見せた後に、ほかの端末が直していたら移さない', async () => {
    const id = await place(personal, jsonOf('架空の炊飯器'));
    const { library } = await phone();
    const seen = find(library, '架空の炊飯器');
    await place(personal, jsonOf('架空の炊飯器', { model: 'RC-2' }), 2, id);
    expect(await library.move(seen, household.id)).toBe('changed');
    expect(live(shared)).toEqual([]);
    expect(find(library, '架空の炊飯器').product.model).toBe('RC-2');
  });

  it('移す先に書けないか、元が「見るだけ」なら、送る前に断る', async () => {
    await place(personal, jsonOf('自分のもの'));
    await place(club, jsonOf('町内会のもの'));
    const { library } = await phone({
      access: everyAccess({ canChange: false }, { canChange: false }),
    });
    expect(await library.move(find(library, '自分のもの'), household.id)).toBe(
      'destination-unavailable',
    );
    expect(await library.move(find(library, '町内会のもの'), personal.id)).toBe('view-only');
    expect([mine.moves, other.moves]).toEqual([[], []]);
  });

  it('「端末に置く」の印と、端末にあるファイルは、取り直さずに移した先へ付け替える', async () => {
    const { library, device } = await phone();
    await library.edit().save(input());
    const { id } = find(library, 'ほしぞら炊飯器');
    await addPhoto(library, id);
    await flush(library);
    expect(await library.placeOnDevice(id, true)).toBeNull();
    await device.idle();
    const got = mine.gotChunks.length;
    expect(await library.move(find(library, 'ほしぞら炊飯器'), household.id)).toBeNull();
    await device.idle();
    const moved = find(library, 'ほしぞら炊飯器');
    expect([...library.state().device.placed.keys()]).toEqual([moved.id]);
    const file = (moved.product as Product).documents[0]?.files[0] ?? expect.fail();
    expect((await library.openFile(moved.id, file)).status).toBe('opened');
    expect([mine.gotChunks.length, shared.gotChunks.length]).toEqual([got, 0]);
  });

  it('元へ戻しても、残した印とぶつからない', async () => {
    const id = await place(personal, jsonOf('架空の炊飯器'));
    const { library, device } = await phone();
    for (const to of [household, club, personal]) {
      expect(await library.move(find(library, '架空の炊飯器'), to.id)).toBeNull();
      await device.idle();
    }
    expect([live(mine).length, live(shared).length, live(other).length]).toEqual([1, 0, 0]);
    expect(library.state().movedIds.get(id)).toBe(find(library, '架空の炊飯器').id);
  });

  it('端末を覚えていなくても移せる', async () => {
    await place(personal, jsonOf('架空の炊飯器'));
    const { library, device } = await phone({ remembered: false });
    expect(await library.move(find(library, '架空の炊飯器'), household.id)).toBeNull();
    await device.idle();
    expect(names(library)).toEqual(['架空の炊飯器']);
  });

  it('移した記録は、知らせる日を決める中身からも、元の保管庫では消えて、移した先に入る', async () => {
    await place(personal, jsonOf('架空の免許'));
    const { library, device } = await phone();
    const settled = () =>
      library
        .settled()
        .map(({ id, products }) => [id, products().map(({ product }) => product.name)]);
    expect(settled()).toContainEqual([personal.id, ['架空の免許']]);
    const before = library.settled().find(({ id }) => id === personal.id)?.change;
    await library.move(find(library, '架空の免許'), household.id);
    await device.idle();
    expect(settled()).toEqual([
      [personal.id, []],
      [household.id, ['架空の免許']],
      [club.id, []],
    ]);
    // 番号が進むので、知らせる日を書き直す
    expect(library.settled().find(({ id }) => id === personal.id)?.change).not.toBe(before);
  });
});

describe('サーバーとのやりとり', () => {
  const answering = (...answers: readonly [unknown, number][]) => {
    const left = [...answers];
    const fetch = vi.fn<(path: string) => Promise<Response>>(() => {
      const [body, status] = left.shift() ?? expect.fail('余分に頼んだ');
      return Promise.resolve(new Response(body === null ? null : JSON.stringify(body), { status }));
    });
    vi.stubGlobal('fetch', fetch);
    const client = libraryApi(httpClient(libraryError), {
      ...{ encode: () => '', decode: () => new Uint8Array(0) },
    });
    return { client, paths: () => fetch.mock.calls.map(([path]) => path) };
  };
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const PAGE = { generation: 1, products: [], more: false };

  it('移した先を頼む引数を知らない、1 つ前の Worker からも受け取れる', async () => {
    const { client, paths } = answering([{ error: 'invalid_request' }, 400], [PAGE, 200]);
    expect((await client.list('v', 3)).products).toEqual([]);
    expect(paths()).toEqual([
      '/api/library/vaults/v/products?after=3&moves=1',
      '/api/library/vaults/v/products?after=3',
    ]);
  });

  it('ほかの理由で断られたら、やり直さない', async () => {
    const { client, paths } = answering([{ error: 'unauthenticated' }, 401]);
    await expect(client.list('v', 3)).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(paths()).toHaveLength(1);
  });

  it('移せたのか、もう移してあったのかを分ける。決まった形でなければ、移せたことにしない', async () => {
    const to = { vaultId: 'w', productId: 'q', keyVersion: 1, record: new Uint8Array(0) };
    const move = { productId: 'p', generation: 1, version: 1, to, event: null };
    expect(await answering([null, 204]).client.move('v', move)).toBe('moved');
    expect(await answering([{ alreadyMoved: true }, 200]).client.move('v', move)).toBe(
      'already-moved',
    );
    await expect(answering([{}, 200]).client.move('v', move)).rejects.toMatchObject({
      code: 'trouble',
    });
  });
});

describe('まとめて移す', () => {
  it('その記録だけの理由なら次へ進み、残りを伝える', async () => {
    const [first] = [
      await place(personal, jsonOf('一つ目')),
      await place(personal, jsonOf('二つ目')),
      await place(personal, jsonOf('三つ目')),
    ];
    const { library } = await phone();
    const chosen = ['一つ目', '二つ目', '三つ目'].map((name) => find(library, name));
    await place(personal, jsonOf('一つ目', { model: 'X' }), 2, first);
    const progress: number[] = [];
    expect(await library.moveAll(chosen, household.id, (moved) => progress.push(moved))).toEqual({
      moved: 2,
      left: [first],
      problem: 'changed',
    });
    expect(progress).toEqual([1, 2]);
    expect([live(mine).length, live(shared).length]).toEqual([1, 2]);
  });

  it('どれも同じになる理由なら、そこで止めて、残りを伝える', async () => {
    for (const name of ['一つ目', '二つ目', '三つ目']) await place(personal, jsonOf(name));
    const { library } = await phone();
    const chosen = ['一つ目', '二つ目', '三つ目'].map((name) => find(library, name));
    let count = 0;
    mine.before = (method) => {
      if (method === 'move' && (count += 1) === 2) mine.fail('move', 'daily-limit');
    };
    const result = await library.moveAll(chosen, household.id);
    expect(result).toEqual({
      ...{ moved: 1, problem: 'daily-limit' },
      left: chosen.slice(1).map(({ id }) => id),
    });
    expect(count).toBe(2);
  });
});

describe('移された記録の、送っていない変更', () => {
  /** つながらない間に直した端末と、その間に移した端末 */
  async function crossed({
    from = household,
    to = personal,
    part = { model: 'RC-9' },
    open = {},
    offline = (at) => edit(at.library, '架空の炊飯器', part),
  }: {
    from?: OpenedVault;
    to?: OpenedVault;
    part?: Partial<ProductInput>;
    open?: Parameters<typeof phone>[0];
    offline?: (at: Phone) => Promise<void>;
  } = {}) {
    const id = await place(from, jsonOf('架空の炊飯器', { note: '元のメモ' }));
    const away = await phone(open);
    const near = await phone();
    for (const server of [mine, shared, other]) server.offline = true;
    await offline(away);
    await away.device.idle();
    for (const server of [mine, shared, other]) server.offline = false;
    expect(await near.library.move(find(near.library, '架空の炊飯器'), to.id)).toBeNull();
    await near.device.idle();
    return { id, away, near };
  }
  const back = async ({ library, device }: Phone) => {
    await library.sync({ resend: true });
    await device.idle();
  };

  it('移した先でまとめて送り、元には何も残らない', async () => {
    const { away, near } = await crossed();
    // 移した後に、移した先で別の項目を直した
    await edit(near.library, '架空の炊飯器', { note: '新しいメモ' });
    await flush(near.library);
    await back(away);
    expect(away.library.state()).toMatchObject({ unsent: 0, sendProblem: null });
    const [arrived, ...rest] = live(mine);
    expect(rest).toEqual([]);
    expect(JSON.parse(await plainOf(personal, arrived ?? expect.fail()))).toMatchObject({
      ...{ model: 'RC-9', note: '新しいメモ' },
    });
    expect(live(shared)).toEqual([]);
    expect(away.device.store.outbox.size).toBe(0);
  });

  it('同じ項目がぶつかったときだけ、移した先で選んでもらう', async () => {
    const { away, near } = await crossed({ part: { note: '外出先のメモ' } });
    await edit(near.library, '架空の炊飯器', { note: '家のメモ' });
    await flush(near.library);
    await back(away);
    const { id, vaultId, waiting } = find(away.library, '架空の炊飯器');
    expect(vaultId).toBe(personal.id);
    if (waiting?.step !== 'choose') return expect.fail('選ばせていない');
    expect(waiting.conflicts).toHaveLength(1);
    const [conflict] = waiting.conflicts;
    expect(
      await away.library.choose(id, waiting.seen, { [conflict?.key ?? '']: 'mine' }),
    ).toBeNull();
    await flush(away.library);
    expect(await plainOf(personal, live(mine)[0] ?? expect.fail())).toContain('外出先のメモ');
  });

  it('まだ送っていない写真も、移した先の鍵で暗号化し直して送る', async () => {
    const { away } = await crossed({
      offline: async ({ library }) => {
        expect(await addPhoto(library, find(library, '架空の炊飯器').id)).toBeNull();
      },
    });
    await back(away);
    expect(away.library.state()).toMatchObject({ unsent: 0, lost: [] });
    const entry = find(away.library, '架空の炊飯器');
    const file = (entry.product as Product).documents[0]?.files[0] ?? expect.fail();
    expect([...mine.files.keys()]).toEqual([file.id]);
    expect(shared.files.size).toBe(0);
    expect((await away.library.openFile(entry.id, file)).status).toBe('opened');
  });

  it('消す変更は、移した先で消す', async () => {
    const { away } = await crossed({
      offline: async ({ library }) => {
        expect(await library.remove(find(library, '架空の炊飯器'))).toBeNull();
      },
    });
    await back(away);
    expect(live(mine)[0]).toMatchObject({ deletedAt: expect.any(Number) as number });
    expect(away.library.state().unsent).toBe(0);
  });

  it('送ったかどうか分からないものは、先に元の保管庫で確かめる', async () => {
    const id = await place(household, jsonOf('架空の炊飯器'));
    const away = await phone();
    const near = await phone();
    // 書けたのに、応答だけが届かない
    shared.lose('put');
    await edit(away.library, '架空の炊飯器', { model: 'RC-9' });
    await away.device.idle();
    await near.library.sync({ fresh: true });
    expect(shared.products.get(id)?.version).toBe(2);
    expect(await near.library.move(find(near.library, '架空の炊飯器'), personal.id)).toBeNull();
    await back(away);
    await away.device.retry();
    expect(away.library.state().unsent).toBe(0);
    expect(live(mine)).toHaveLength(1);
    expect(live(mine)[0]?.version).toBe(1);
  });

  it('元では見られなかった人が 1 人でもいる所へは、行き先を出して確かめてから送る', async () => {
    const { id, away } = await crossed({ from: personal, to: household });
    await back(away);
    const { waiting } = find(away.library, '架空の炊飯器');
    expect(waiting).toMatchObject({ step: 'moved', how: 'confirm', vault: { name: HOME } });
    expect(shared.sent).toEqual([]);
    if (waiting?.step !== 'moved') return expect.fail();
    expect(await away.library.followMove(id, waiting.seen)).toBeNull();
    await away.device.idle();
    expect(await plainOf(household, live(shared)[0] ?? expect.fail())).toContain('RC-9');
    expect(away.library.state().unsent).toBe(0);
  });

  // 見られる人はサーバーが返すので、隠されていても分からない
  it.each([
    ['ほかの人が隠されている', () => personal, [HANAKO]],
    ['人がまだ分からない', () => personal, []],
    ['元と同じ人だけに見える', () => household, [HANAKO, TARO]],
    ['元と違う人に見える', () => household, [HANAKO, UMI]],
  ] as const)('共有の保管庫へは、%sときも、必ず確かめる', async (_, from, people) => {
    const access = everyAccess({}, { people });
    const { away } = await crossed({ from: from(), to: club, open: { access } });
    await back(away);
    const { waiting } = find(away.library, '架空の炊飯器');
    expect(waiting).toMatchObject({ how: 'confirm' });
    if (waiting?.step !== 'moved') return expect.fail();
    expect(movedNoteText(waiting)).toContain('「町内会」の全員が見られるようになります。');
    expect(other.sent).toEqual([]);
  });

  it('入っているのに鍵を開いていなければ、残したまま待ち、開いたら続ける', async () => {
    const { id, away } = await crossed({
      from: household,
      to: club,
      open: { vaults: [personal, household] },
    });
    await back(away);
    expect(find(away.library, '架空の炊飯器').waiting).toMatchObject({ how: 'open', vault: null });
    expect(away.device.store.outbox.size).toBe(1);
    away.library.open(account);
    await back(away);
    const { waiting } = find(away.library, '架空の炊飯器');
    expect(waiting).toMatchObject({ how: 'confirm' });
    expect(await away.library.followMove(id, waiting?.seen ?? '')).toBeNull();
    await away.device.idle();
    expect(away.library.state().unsent).toBe(0);
    expect(await plainOf(club, live(other)[0] ?? expect.fail())).toContain('RC-9');
  });

  it.each([
    ['入っていない', () => new Map<string, VaultAccess>()],
    ['見るだけ', () => everyAccess({}, { canChange: false })],
  ])('移した先に%sなら、自分だけの保管庫に入れるか、捨てるかを選ぶ', async (reason, access) => {
    const vaults = reason === '見るだけ' ? account.vaults : [personal, household];
    const { id, away } = await crossed({ to: club, open: { access: access(), vaults } });
    await back(away);
    const { waiting } = find(away.library, '架空の炊飯器');
    expect(waiting).toMatchObject({ step: 'moved', how: 'lost' });
    expect(await away.library.takeOut(id, waiting?.seen ?? '')).toBeNull();
    await away.device.idle();
    expect(await plainOf(personal, live(mine)[0] ?? expect.fail())).toContain('RC-9');
    expect(away.library.state().unsent).toBe(0);
  });

  it('自分だけの保管庫から、開けない所へ移されていても、自分だけの保管庫に入れ直せる', async () => {
    const { id, away } = await crossed({
      ...{ from: personal, to: club },
      open: { vaults: [personal], access: new Map() },
    });
    await back(away);
    const { waiting } = find(away.library, '架空の炊飯器');
    expect(waiting).toMatchObject({ how: 'lost' });
    expect(await away.library.takeOut(id, waiting?.seen ?? '')).toBeNull();
    await away.device.idle();
    expect(live(mine)).toHaveLength(1);
    expect(away.library.state().unsent).toBe(0);
  });

  it('付け替えを端末に書けなければ、何も変えず、書けるようになってから続ける', async () => {
    const { away } = await crossed();
    const real = away.device.store.transfer.bind(away.device.store);
    away.device.store.transfer = () => Promise.reject(new Error('full'));
    await back(away);
    expect(away.device.store.outbox.size).toBe(1);
    const waiting = away.library.state().entries.filter((entry) => entry.waiting);
    expect(waiting.map(({ product }) => product.model)).toEqual(['RC-9']);
    expect(mine.sent).toEqual([]);
    away.device.store.transfer = real;
    await back(away);
    expect(away.library.state().unsent).toBe(0);
  });

  it('端末を覚えていなくても、付け替えて送る', async () => {
    const { away } = await crossed({ open: { remembered: false } });
    await back(away);
    expect(away.library.state().unsent).toBe(0);
    expect(await plainOf(personal, live(mine)[0] ?? expect.fail())).toContain('RC-9');
  });

  it.each([
    ['移した先', () => personal, '移した先へ付け替えた'],
    ['自分だけの保管庫', () => club, '入れ直した'],
  ] as const)(
    '覚えない端末で引き継いだ変更は、%sで送り終わるまで、端末に残す',
    async (_, to, how) => {
      const { id, away } = await crossed({ to: to() });
      away.library.close();
      const access = how === '入れ直した' ? everyAccess({}, { canChange: false }) : everyAccess();
      const library = away.device.tab({ api: api() });
      library.follow(access);
      library.open({ ...account, remembered: false });
      mine.before = (method) => {
        if (method === 'put') mine.fail('put');
      };
      await library.sync({ resend: true });
      await away.device.idle();
      if (how === '入れ直した') {
        const { waiting } = find(library, '架空の炊飯器');
        expect(await library.takeOut(id, waiting?.seen ?? '')).toBeNull();
        await away.device.idle();
      }
      expect(library.state().entries.filter(({ waiting }) => waiting)).toMatchObject([
        { vaultId: personal.id, waiting: { step: 'send' } },
      ]);
      expect(away.device.store.outbox.size).toBe(1);
      mine.before = null;
      await library.sync({ resend: true });
      await away.device.idle();
      expect(library.state().unsent).toBe(0);
      expect(away.device.store.outbox.size).toBe(0);
    },
  );

  describe('移した先を開けず、移した先が返らないとき', () => {
    /** 受け取る前に、元の印から移した先を除く。サーバーは、開けない人にそう返す */
    async function hidden(access = everyAccess(), change = true) {
      const id = await place(household, jsonOf('架空の炊飯器', { note: '元のメモ' }));
      const away = await phone({ access });
      const near = await phone();
      if (change) {
        shared.offline = true;
        await edit(away.library, '架空の炊飯器', { model: 'RC-9' });
        await away.device.idle();
        shared.offline = false;
      }
      await near.library.move(find(near.library, '架空の炊飯器'), personal.id);
      await near.device.idle();
      shared.place({ ...{ id, version: 2, changedAt: shared.time, record: null } });
      for (const { id: moved } of live(mine)) mine.products.delete(moved);
      return { id, away };
    }

    it('送っていない変更がなければ、消えた記録として片付ける', async () => {
      const { away } = await hidden(everyAccess(), false);
      await back(away);
      expect(away.library.state()).toMatchObject({ entries: [], unsent: 0, sendProblem: null });
    });

    it('送っていない変更は残し、登録し直すか捨てるかを選べる', async () => {
      const { id, away } = await hidden();
      await back(away);
      const { waiting } = find(away.library, '架空の炊飯器');
      expect(waiting).toMatchObject({ step: 'gone' });
      expect(live(shared)).toEqual([]);
      expect(await away.library.registerAgain(id, waiting?.seen ?? '')).toBeNull();
      await away.device.idle();
      const [again] = live(shared);
      expect(again?.id).not.toBe(id);
      expect(await plainOf(household, again ?? expect.fail())).toContain('RC-9');
      expect(away.library.state().unsent).toBe(0);
    });

    it('直している間に移されていたら、保存で「なくなった」と返す', async () => {
      const id = await place(household, jsonOf('架空の炊飯器'));
      const away = await phone();
      const editor = away.library.edit(find(away.library, '架空の炊飯器').id);
      shared.place({ ...{ id, version: 2, changedAt: shared.time, record: null } });
      await back(away);
      const saved = await editor.save({ ...toInput(editor.start), model: 'RC-9' });
      expect(saved).toEqual({ status: 'gone' });
    });
  });

  it('同じ保管庫の別の記録へ移したと言われても、黙ってまとめない', async () => {
    const [id, unrelated] = [
      await place(personal, jsonOf('架空の炊飯器')),
      await place(personal, jsonOf('架空の車')),
    ];
    const away = await phone();
    mine.offline = true;
    await edit(away.library, '架空の炊飯器', { model: 'RC-9' });
    await away.device.idle();
    mine.offline = false;
    const movedTo = { vaultId: personal.id, productId: unrelated };
    mine.place({ ...{ id, version: 2, changedAt: mine.time, record: null }, movedTo } as never);
    await back(away);
    expect(find(away.library, '架空の炊飯器').waiting).toMatchObject({ how: 'lost' });
    expect(mine.products.get(unrelated)?.version).toBe(1);
  });

  it('大きくしすぎた内容は、移されていても、送信待ちに置かずに断る', async () => {
    await place(household, jsonOf('架空の炊飯器', { 知らない項目: 'あ'.repeat(10_600) }));
    const [away, near] = [await phone(), await phone()];
    const editor = away.library.edit(find(away.library, '架空の炊飯器').id);
    await near.library.move(find(near.library, '架空の炊飯器'), personal.id);
    await near.device.idle();
    await back(away);
    const saved = await editor.save({ ...toInput(editor.start), model: 'RC-9' });
    expect(saved).toEqual({ status: 'failed', problem: 'too-large' });
    expect(away.library.state().unsent).toBe(0);
  });

  it('直している間に移されていたら、保存した内容を、移した先でまとめる', async () => {
    await place(household, jsonOf('架空の炊飯器', { note: '元のメモ' }));
    const [away, near] = [await phone(), await phone()];
    const editor = away.library.edit(find(away.library, '架空の炊飯器').id);
    await near.library.move(find(near.library, '架空の炊飯器'), personal.id);
    await near.device.idle();
    await back(away);
    const saved = await editor.save({ ...toInput(editor.start), model: 'RC-9' });
    expect(saved.status).toBe('saved');
    await away.device.idle();
    expect(live(shared)).toEqual([]);
    const plain = await plainOf(personal, live(mine)[0] ?? expect.fail());
    expect(plain).toContain('RC-9');
    expect(plain).toContain('元のメモ');
    expect(away.library.state().unsent).toBe(0);
  });

  it('ほかの端末の「端末に置く」の印も、移した先へ付け替えて、取り直す', async () => {
    const near = await phone();
    await near.library.edit().save(input(), undefined, household.id);
    await addPhoto(near.library, find(near.library, 'ほしぞら炊飯器').id);
    await flush(near.library);
    const away = await phone();
    await away.library.placeOnDevice(find(away.library, 'ほしぞら炊飯器').id, true);
    await away.device.idle();
    await near.library.move(find(near.library, 'ほしぞら炊飯器'), personal.id);
    await near.device.idle();
    await back(away);
    const { id, product } = find(away.library, 'ほしぞら炊飯器');
    const [file] = (product as Product).documents[0]?.files ?? [];
    expect([...away.library.state().device.placed]).toEqual([[id, [file?.id]]]);
    expect(away.library.state().device.files.has(file?.id ?? '')).toBe(true);
  });
});
