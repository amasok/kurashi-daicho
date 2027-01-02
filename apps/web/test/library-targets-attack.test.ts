// 契約の対象を、失敗する応答・重なる端末・おかしなサーバーで壊しにいく (docs/contract-targets.md)。記録は架空のもの
import type { CurrentSignalsResponse } from '@torisetsu/contract/reminder';
import { decryptRecord, generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import type { CalendarDate, Product } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { composeNotice, type NoticePorts } from '../src/app/push/compose.ts';
import type { LibraryApi, ProductState } from '../src/contexts/library/application/ports.ts';
import { applyInput, toInput } from '../src/contexts/library/application/product-input.ts';
import { recordVault, sealRecord } from '../src/contexts/library/application/records.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';
import type { Library, LibraryAccount, VaultAccess } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer, flush, input, text } from './support/library.ts';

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
const api = (): LibraryApi => ({
  ...mine.api,
  list: (vaultId, ...rest) => serverOf(vaultId).api.list(vaultId, ...rest),
  put: (vaultId, ...rest) => serverOf(vaultId).api.put(vaultId, ...rest),
  purge: (vaultId, ...rest) => serverOf(vaultId).api.purge(vaultId, ...rest),
  move: (vaultId, ...rest) => serverOf(vaultId).api.move(vaultId, ...rest),
});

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

const ACCESS: VaultAccess = {
  ...{ paused: false, canChange: true, isOwned: true, name: 'みどり家' },
  people: [
    ...[{ accountId: 'hanako', name: 'はなこ', isSelf: true, isOwner: true }],
    ...[{ accountId: 'taro', name: 'たろう', isSelf: false, isOwner: false }],
  ].map((each) => ({ ...each, canChange: true, joinedAt: 1 })),
};
async function phone() {
  const device = new FakeDevice(mine, ['hanako']);
  const library = device.tab({ api: api() });
  library.follow(
    new Map([
      [household.id, ACCESS],
      [club.id, { ...ACCESS, name: '町内会' }],
    ]),
  );
  library.open(account);
  await library.sync();
  await device.idle();
  return { device, library };
}

const json = (name: string, kind: string, more: object = {}) =>
  JSON.stringify({
    ...{ format: 1, name, kind, warranties: [], documents: [], editedAt: 1 },
    ...more,
  });
async function place(vault: OpenedVault, content: string, version = 1, id = crypto.randomUUID()) {
  await serverOf(vault.id).write({ ...account, vaults: [vault] }, id, version, content);
  return id;
}
const linkedTo = (...ids: string[]) => ({ targets: ids.map((id) => ({ id })) });
const find = (library: Library, name: string): ProductEntry =>
  library.state().entries.find(({ product }) => product.name === name) ??
  expect.fail(`${name} がない`);
async function plainsOf(vault: OpenedVault): Promise<Product[]> {
  const { key } = await recordVault(vault);
  const live = [...serverOf(vault.id).products.values()].filter(({ record }) => record !== null);
  return Promise.all(
    live.map(async (state: ProductState) => {
      if (state.record === null) return expect.fail('記録がない');
      const { id, version, keyVersion, record } = state;
      const context = { vault: vault.id, type: 'product', id, version, keyVersion } as const;
      return JSON.parse(text(await decryptRecord(key, context, record))) as Product;
    }),
  );
}

async function carAndContract() {
  const car = await place(personal, json('架空の車', 'car'));
  await place(personal, json('架空の保険', 'contract', linkedTo(car)));
  return car;
}
const BOTH = ['架空の保険', '架空の車'];

/**
 * 知らせずに切らない。移した先の契約には、移した先の車が付いているか、そうでなければ、
 * 契約は元の保管庫に、元の対象のまま残っている
 */
async function expectLinkKept(car: string) {
  const moved = (await plainsOf(household)).find(({ name }) => name === '架空の保険');
  if (moved) {
    const arrived = [...shared.products.values()].map(({ id }) => id);
    expect(moved.targets).toHaveLength(1);
    expect(arrived).toContain(moved.targets?.[0]?.id);
    expect(moved.targets?.[0]?.id).not.toBe(car);
    return;
  }
  const kept = (await plainsOf(personal)).find(({ name }) => name === '架空の保険');
  expect(kept?.targets).toEqual([{ id: car }]);
}

describe('まとめて移す途中の、失敗と重なり', () => {
  it('車を移した応答がなくなっても、つないだまま移る', async () => {
    const car = await carAndContract();
    const { library, device } = await phone();
    mine.lose('move');
    const result = await library.moveAll(
      BOTH.map((name) => find(library, name)),
      household.id,
    );
    await device.idle();
    expect(result).toMatchObject({ moved: 2, left: [] });
    await expectLinkKept(car);
  });

  it('ほかの端末が先に車を同じ所へ移していても、古い画面からの移動で、つないだまま移る', async () => {
    const car = await carAndContract();
    const [stale, near] = [await phone(), await phone()];
    const chosen = BOTH.map((name) => find(stale.library, name));
    expect(await near.library.move(find(near.library, '架空の車'), household.id)).toBeNull();
    await near.device.idle();
    await stale.library.moveAll(chosen, household.id);
    await stale.device.idle();
    await expectLinkKept(car);
  });

  it('車を移している間に、契約の対象を足したら、古い内容で移さない', async () => {
    const car = await carAndContract();
    const home = await place(personal, json('架空の家', 'home'));
    const { library, device } = await phone();
    const gate = mine.hold('move');
    const moving = library.moveAll(
      BOTH.map((name) => find(library, name)),
      household.id,
    );
    await gate.reached;
    const editor = library.edit(find(library, '架空の保険').id);
    const saved = await editor.save({
      ...toInput(editor.start),
      targets: [{ id: car }, { id: home }],
    });
    expect(saved.status).toBe('saved');
    gate.release();
    await moving;
    await flush(library);
    await device.idle();
    const all = [...(await plainsOf(personal)), ...(await plainsOf(household))];
    const contracts = all.filter(({ name }) => name === '架空の保険');
    expect(contracts).toHaveLength(1);
    // 足した家は消えない
    expect(contracts[0]?.targets?.map(({ id }) => id)).toContain(home);
  });
});

describe('おかしなサーバー', () => {
  it.each([
    ['契約自身の移した先', 'self'],
    ['別の保管庫にある車', 'foreign'],
  ] as const)('車の移した先を%sと偽られても、その ID を付けない', async (_what, forged) => {
    const car = crypto.randomUUID();
    const foreign = await place(club, json('架空の他人の車', 'car'));
    const contractId = await place(personal, json('架空の保険', 'contract', linkedTo(car)));
    mine.place({
      ...{ id: car, version: 2, changedAt: 1, deletedAt: null, record: null },
      movedTo: {
        vaultId: household.id,
        productId: forged === 'self' ? contractId : foreign,
      },
    } as Parameters<FakeLibraryServer['place']>[0]);
    const { library, device } = await phone();
    expect(await library.move(find(library, '架空の保険'), household.id)).toBeNull();
    await device.idle();
    const [moved] = await plainsOf(household);
    expect(moved?.name).toBe('架空の保険');
    expect(moved?.targets).toBeUndefined();
  });

  it('印がほかの保管庫を指すなら、移す先に同じ ID の車があっても、付けない', async () => {
    const car = crypto.randomUUID();
    const there = await place(household, json('架空の別の車', 'car'));
    await place(personal, json('架空の保険', 'contract', linkedTo(car)));
    mine.place({
      ...{ id: car, version: 2, changedAt: 1, deletedAt: null, record: null },
      movedTo: { vaultId: club.id, productId: there },
    } as Parameters<FakeLibraryServer['place']>[0]);
    const { library, device } = await phone();
    expect(await library.move(find(library, '架空の保険'), household.id)).toBeNull();
    await device.idle();
    const moved = (await plainsOf(household)).find(({ name }) => name === '架空の保険');
    expect(moved).toBeDefined();
    expect(moved?.targets).toBeUndefined();
  });

  it('移した印が輪になっていても、止まって、その ID を付けない', async () => {
    const [car, loop] = [crypto.randomUUID(), crypto.randomUUID()];
    await place(personal, json('架空の保険', 'contract', linkedTo(car)));
    const mark = (id: string, vaultId: string, productId: string) =>
      ({
        ...{ id, version: 2, changedAt: 1, deletedAt: null, record: null },
        movedTo: { vaultId, productId },
      }) as Parameters<FakeLibraryServer['place']>[0];
    mine.place(mark(car, household.id, loop));
    shared.place(mark(loop, personal.id, car));
    const { library, device } = await phone();
    expect(await library.move(find(library, '架空の保険'), household.id)).toBeNull();
    await device.idle();
    const [moved] = await plainsOf(household);
    expect(moved?.name).toBe('架空の保険');
    expect(moved?.targets).toBeUndefined();
  });

  it('消耗品の車の移した先を、人と偽られても、人は付けない', async () => {
    const person = await place(household, json('はなこの控え', 'person'));
    const car = crypto.randomUUID();
    await place(personal, json('架空のオイル', 'supply', linkedTo(car)));
    mine.place({
      ...{ id: car, version: 2, changedAt: 1, deletedAt: null, record: null },
      movedTo: { vaultId: household.id, productId: person },
    } as Parameters<FakeLibraryServer['place']>[0]);
    const { library, device } = await phone();
    expect(await library.move(find(library, '架空のオイル'), household.id)).toBeNull();
    await device.idle();
    const moved = (await plainsOf(household)).find(({ name }) => name === '架空のオイル');
    expect(moved).toBeDefined();
    expect(moved?.targets).toBeUndefined();
  });
});

describe('抜けた保管庫や「見るだけ」から持ち出す (moveOut)', () => {
  /** 共有の保管庫の契約に、送っていない変更を残す */
  async function unsentContract() {
    const car = await place(household, json('架空の車', 'car'));
    await place(household, json('架空の保険', 'contract', linkedTo(car)));
    const away = await phone();
    shared.offline = true;
    const editor = away.library.edit(find(away.library, '架空の保険').id);
    await editor.save({ ...toInput(editor.start), note: '持ち出すメモ' });
    await away.device.idle();
    return { ...away, car };
  }
  const carried = async () => (await plainsOf(personal)).find(({ name }) => name === '架空の保険');

  it('抜けた保管庫の対象の ID は、自分だけの保管庫へ持ち込まない', async () => {
    const { library, device } = await unsentContract();
    library.open({ ...account, vaults: [personal, club], ended: [household] });
    await library.sync();
    await device.idle();
    const [left] = library.state().leftovers;
    expect(await library.takeOut(left?.id ?? '', left?.seen ?? '')).toBeNull();
    await flush(library);
    await device.idle();
    const sent = await carried();
    expect(sent).toMatchObject({ note: '持ち出すメモ' });
    expect(sent?.targets).toBeUndefined();
  });

  it.each([
    ['まっすぐ', () => [personal]],
    ['ほかを経て', () => [club, personal]],
  ])('車が自分だけの保管庫へ%s移っていれば、持ち出した契約をつなぎ直す', async (_how, route) => {
    const { library, device, car } = await unsentContract();
    shared.offline = false;
    mine.offline = false;
    const near = await phone();
    for (const { id } of route()) {
      expect(await near.library.move(find(near.library, '架空の車'), id)).toBeNull();
      await near.device.idle();
    }
    shared.fail('put');
    library.follow(
      new Map([
        [household.id, { ...ACCESS, canChange: false }],
        [club.id, ACCESS],
      ]),
    );
    await library.sync({ fresh: true });
    await device.idle();
    const entry = find(library, '架空の保険');
    expect(await library.takeOut(entry.id, entry.waiting?.seen ?? '')).toBeNull();
    await flush(library);
    await device.idle();
    const sent = await carried();
    expect(sent?.targets).toEqual([{ id: find(library, '架空の車').id }]);
    expect(sent?.targets?.[0]?.id).not.toBe(car);
  });
});

describe('送っていない変更の対象が、契約より後に移ったとき', () => {
  it('車が移った後の移した先を受け取るまでは、足した対象を落とさずに待つ', async () => {
    const car = await place(household, json('架空の車', 'car'));
    await place(household, json('架空の保険', 'contract'));
    const [away, near] = [await phone(), await phone()];
    shared.offline = true;
    const editor = away.library.edit(find(away.library, '架空の保険').id);
    await editor.save({ ...toInput(editor.start), targets: [{ id: car }] });
    await away.device.idle();
    const receive = async () => {
      await away.library.sync({ fresh: true });
      await flush(away.library);
      await away.device.idle();
    };
    const later = () => {
      for (const server of [mine, shared]) server.time += 1000;
    };
    const moveTo = async (name: string) => {
      shared.offline = false;
      later();
      expect(await near.library.move(find(near.library, name), personal.id)).toBeNull();
      await near.device.idle();
      later();
    };
    await moveTo('架空の保険');
    // 自分だけの保管庫だけを受け取る。車は、まだ移っていない
    shared.offline = true;
    await receive();
    await moveTo('架空の車');
    // 元の保管庫だけを受け取る。車が移ったことは分かるが、移した先の車は届いていない
    mine.before = (method) => {
      if (method === 'list') mine.fail('list', 'trouble');
    };
    await receive();
    expect(away.library.state().entries).toContainEqual(
      expect.objectContaining({
        waiting: expect.objectContaining({ step: 'moved', how: 'wait' }) as unknown,
      }),
    );
    mine.before = null;
    await receive();
    await receive();
    const sent = (await plainsOf(personal)).find(({ name }) => name === '架空の保険');
    expect(find(away.library, '架空の保険').waiting).toBeNull();
    expect(sent?.targets).toEqual([{ id: find(away.library, '架空の車').id }]);
  });
});

describe('登録し直しと、付け外し', () => {
  it('つながらないまま足した車を、つながらないまま契約の対象にできる', async () => {
    const { library } = await phone();
    for (const server of [mine, shared, other]) server.offline = true;
    const added = await library.edit().save(input({ kind: 'car', name: '架空の車' }));
    expect(added.status).toBe('saved');
    const { id } = find(library, '架空の車');
    await library.edit().save(input({ kind: 'contract', name: '架空の保険', targets: [{ id }] }));
    expect(find(library, '架空の保険').product.targets).toEqual([{ id }]);
  });

  it('上限を超えてまとまった契約も、ほかの所を直せて、減らせる。増やせない', () => {
    const ids = Array.from({ length: 12 }, () => crypto.randomUUID());
    const base = {
      ...{ format: 1, name: '架空の保険', kind: 'contract', warranties: [], documents: [] },
      ...{ editedAt: 1, targets: ids.map((id) => ({ id })) },
    } as Product;
    const renamed = applyInput(base, { ...toInput(base), name: '架空の別の保険' }, 2);
    expect(renamed?.targets).toHaveLength(12);
    const reduced = applyInput(
      base,
      { ...toInput(base), targets: base.targets?.slice(1) ?? [] },
      2,
    );
    expect(reduced?.targets).toHaveLength(11);
    const more = [...(base.targets ?? []), { id: crypto.randomUUID() }];
    expect(applyInput(base, { ...toInput(base), targets: more }, 2)).toBeNull();
  });

  it('人の対象の種類は、編集して保存しても落ちない', () => {
    const person = { id: crypto.randomUUID(), kind: 'person' } as const;
    const base = {
      ...{ format: 1, name: '架空の保険', kind: 'contract', warranties: [], documents: [] },
      ...{ editedAt: 1, targets: [person] },
    } as Product;
    const car = { id: crypto.randomUUID() };
    const next = applyInput(base, { ...toInput(base), targets: [person, car] }, 2);
    expect(next?.targets).toEqual([person, car]);
  });
});

describe('通知の文の対象', () => {
  const NOW = Date.parse('2027-01-02T12:00:00+09:00');
  const car = (more: object = {}): Product => ({
    ...{ format: 1, name: 'あおぞら号', kind: 'car', warranties: [], documents: [] },
    ...{ editedAt: 1 },
    ...more,
  });
  const contract = (kind: string, ...targets: string[]): Product =>
    car({
      name: '架空の保険',
      kind,
      deadlines: [
        {
          ...{ id: crypto.randomUUID(), name: '更新', action: 'renew' },
          ...{ dueOn: '2027-01-09' as CalendarDate, notice: [7] },
        },
      ],
      ...linkedTo(...targets),
    });

  async function compose(records: readonly (readonly [string, Product])[], due: string[]) {
    const vault = await newVault();
    const sealing = await recordVault(vault);
    const copies = new Map<string, ProductState>();
    for (const [id, product] of records) {
      const sealed = await sealRecord(sealing, id, 1, product);
      copies.set(id, { id, change: 1, changedAt: 1, deletedAt: null, ...sealed });
    }
    const copy = vi.fn<NoticePorts['copy']>((_account, _vault, id) =>
      Promise.resolve(copies.get(id) ?? null),
    );
    const view = {
      ...{ accountId: 'hanako', enabled: true, done: {}, unsent: {}, muted: [] },
      deadlines: { '2027-01-02': due.map((id) => `${vault.id} ${id}`) },
    };
    const answer: CurrentSignalsResponse = {
      ...{ enabled: true, accountId: 'hanako', deadlines: true },
      vaults: [{ id: vault.id, signals: [] }],
    };
    const notice = await composeNotice({
      device: () =>
        Promise.resolve({ accountId: 'hanako', deviceId: 'phone', vaults: [vault], view }),
      ask: () => Promise.resolve(answer),
      copy,
      now: () => NOW,
    });
    return { notice, copy };
  }
  const uuid = () => crypto.randomUUID();

  it('対象が 10 個ずつの契約が 5 つあっても、開くのは契約 3 つと、対象 3 つまで', async () => {
    const cars = Array.from({ length: 10 }, () => uuid());
    const contracts = Array.from({ length: 5 }, () => uuid());
    const { copy } = await compose(
      [
        ...cars.map((id) => [id, car()] as const),
        ...contracts.map((id) => [id, contract('contract', ...cars)] as const),
      ],
      contracts,
    );
    expect(copy).toHaveBeenCalledTimes(6);
  });

  it('改行と向きを変える文字のある対象の名前で、行を増やせない', async () => {
    const [id, target] = [uuid(), uuid()];
    const name = '一\n二\u202e三';
    const { notice } = await compose(
      [
        [id, contract('contract', target)],
        [target, car({ name })],
      ],
      [id],
    );
    expect(notice?.title).toMatch(/^架空の保険（一 二 三）の更新の期限が近づいています$/u);
    expect(notice?.body).toBe('');
  });

  it('自分自身を指す対象と、消耗品に付いた人は、添えない', async () => {
    const [self, supply, person] = [uuid(), uuid(), uuid()];
    const { notice } = await compose(
      [
        [self, contract('contract', self)],
        [supply, contract('supply', person)],
        [person, car({ kind: 'person', name: 'はなこの控え' })],
      ],
      [self, supply],
    );
    expect(`${notice?.title ?? ''}\n${notice?.body ?? ''}`).not.toContain('（');
  });
});
