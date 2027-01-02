// 契約と消耗品の対象を、移しても・直しても・消えても間違えないこと (docs/contract-targets.md)。記録は架空のもの
import { decryptRecord, generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import type { Product } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LibraryApi, ProductState } from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import { recordVault } from '../src/contexts/library/application/records.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';
import { cutLinks } from '../src/contexts/library/application/target-links.ts';
import type { Library, LibraryAccount, VaultAccess } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer, flush, input, text } from './support/library.ts';

let mine: FakeLibraryServer;
let shared: FakeLibraryServer;
let personal: OpenedVault;
let household: OpenedVault;
let account: LibraryAccount;

const newVault = async (): Promise<OpenedVault> => ({
  id: crypto.randomUUID(),
  keyVersion: 1,
  key: await importVaultKey(generateVaultKey()),
});
/** 3 つ目の保管庫。続けて移すときに使う */
let club: OpenedVault;
let third: FakeLibraryServer;
const serverOf = (vaultId: string) =>
  vaultId === household.id ? shared : vaultId === club.id ? third : mine;
const api = (): LibraryApi => ({
  ...mine.api,
  list: (vaultId, ...rest) => serverOf(vaultId).api.list(vaultId, ...rest),
  put: (vaultId, ...rest) => serverOf(vaultId).api.put(vaultId, ...rest),
  purge: (vaultId, ...rest) => serverOf(vaultId).api.purge(vaultId, ...rest),
  move: (vaultId, ...rest) => serverOf(vaultId).api.move(vaultId, ...rest),
});

beforeEach(async () => {
  [mine, shared, third] = [1, 2, 3].map(() => new FakeLibraryServer()) as [
    ...[FakeLibraryServer, FakeLibraryServer, FakeLibraryServer],
  ];
  for (const server of [mine, shared, third]) server.destination = serverOf;
  [personal, household, club] = [await newVault(), await newVault(), await newVault()];
  account = { accountId: 'hanako', remembered: true, vaults: [personal, household] };
});

interface Phone {
  readonly device: FakeDevice;
  readonly library: Library;
}
const ACCESS: VaultAccess = {
  ...{ paused: false, canChange: true, isOwned: true, name: 'みどり家' },
  people: [
    ...[{ accountId: 'hanako', name: 'はなこ', isSelf: true, isOwner: true }],
    ...[{ accountId: 'taro', name: 'たろう', isSelf: false, isOwner: false }],
  ].map((each) => ({ ...each, canChange: true, joinedAt: 1 })),
};
async function phone(): Promise<Phone> {
  const device = new FakeDevice(mine, ['hanako']);
  const library = device.tab({ api: api() });
  library.follow(new Map([household, club].map(({ id }) => [id, ACCESS])));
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
const targetsOf = (library: Library, name: string) => find(library, name).product.targets;
const idOf = (library: Library, name: string) => find(library, name).id;
const live = (server: FakeLibraryServer) =>
  [...server.products.values()].filter(({ record }) => record !== null);
async function plainsOf(vault: OpenedVault): Promise<Product[]> {
  const { key } = await recordVault(vault);
  return Promise.all(
    live(serverOf(vault.id)).map(async (state: ProductState) => {
      if (state.record === null) return expect.fail('記録がない');
      const { id, version, keyVersion, record } = state;
      const context = { vault: vault.id, type: 'product', id, version, keyVersion } as const;
      return JSON.parse(text(await decryptRecord(key, context, record))) as Product;
    }),
  );
}
async function edit(library: Library, name: string, part: Parameters<typeof input>[0]) {
  const editor = library.edit(idOf(library, name));
  expect((await editor.save({ ...toInput(editor.start), ...part })).status).toBe('saved');
}
const offline = (isOffline: boolean) => {
  for (const server of [mine, shared]) server.offline = isOffline;
};

describe('契約を移す', () => {
  it('先に移した対象には、移した先でつなぎ直す。ほかの対象は外す', async () => {
    const car = await place(personal, json('架空の車', 'car'));
    const home = await place(personal, json('架空の家', 'home'));
    await place(personal, json('架空の保険', 'contract', linkedTo(car, home)));
    const { library, device } = await phone();
    expect(await library.move(find(library, '架空の車'), household.id)).toBeNull();
    await device.idle();
    // 対象を移しただけでは、契約は書き換えない
    expect(targetsOf(library, '架空の保険')).toEqual([{ id: car }, { id: home }]);
    const entry = find(library, '架空の保険');
    expect(cutLinks(library.state(), [entry], household.id)).toMatchObject({
      targets: [find(library, '架空の家')],
      unnamed: 0,
    });
    expect(await library.move(entry, household.id)).toBeNull();
    await device.idle();
    const linked = [{ id: idOf(library, '架空の車') }];
    expect(targetsOf(library, '架空の保険')).toEqual(linked);
    const sent = (await plainsOf(household)).find(({ name }) => name === '架空の保険');
    // 直したのではないので、直した日時は変えない
    expect(sent).toMatchObject({ targets: linked, editedAt: 1 });
  });

  it('続けて移した対象にも、最後の移した先でつなぐ。知らせと同じになる', async () => {
    account = { ...account, vaults: [personal, household, club] };
    const car = await place(personal, json('架空の車', 'car'));
    await place(personal, json('架空の保険', 'contract', linkedTo(car)));
    const { library, device } = await phone();
    for (const { id } of [household, club]) {
      expect(await library.move(find(library, '架空の車'), id)).toBeNull();
      await device.idle();
    }
    const entry = find(library, '架空の保険');
    const cut = (to: OpenedVault) => cutLinks(library.state(), [entry], to.id);
    expect(cut(club)).toMatchObject({ targets: [], unnamed: 0, waiting: 0 });
    // 通り過ぎた保管庫では、つながらない
    expect(cut(household)).toMatchObject({ unnamed: 1 });
    expect(await library.move(entry, club.id)).toBeNull();
    await device.idle();
    expect(targetsOf(library, '架空の保険')).toEqual([{ id: idOf(library, '架空の車') }]);
  });

  it('人には、種類も付けたままつなぎ直す', async () => {
    const person = await place(personal, json('はなこの控え', 'person'));
    await place(
      personal,
      json('架空の保険', 'contract', { targets: [{ id: person, kind: 'person' }] }),
    );
    const { library, device } = await phone();
    const chosen = ['架空の保険', 'はなこの控え'].map((name) => find(library, name));
    expect(await library.moveAll(chosen, household.id)).toMatchObject({ moved: 2, left: [] });
    await device.idle();
    expect(targetsOf(library, '架空の保険')).toEqual([
      { id: idOf(library, 'はなこの控え'), kind: 'person' },
    ]);
  });

  it('対象のない契約と、ひも付けられない種類は、中身を 1 文字も変えない', async () => {
    const contract = json('架空の保険', 'contract', { futureField: 1 });
    const odd = json('架空の車', 'car', linkedTo(crypto.randomUUID()));
    await place(personal, contract);
    await place(personal, odd);
    const { library, device } = await phone();
    for (const name of ['架空の保険', '架空の車']) {
      expect(await library.move(find(library, name), household.id)).toBeNull();
    }
    await device.idle();
    const sent = await plainsOf(household);
    expect(sent.map((each) => JSON.stringify(each)).sort()).toEqual([contract, odd].sort());
  });

  it('ほかの保管庫へ移した対象には、つながない', async () => {
    const car = await place(personal, json('架空の車', 'car'));
    await place(personal, json('架空の保険', 'contract', linkedTo(car)));
    const elsewhere = { vaultId: club.id, productId: crypto.randomUUID() };
    mine.place({
      ...{ id: car, version: 2, changedAt: 1, deletedAt: null, record: null, movedTo: elsewhere },
    });
    const { library, device } = await phone();
    expect(await library.move(find(library, '架空の保険'), household.id)).toBeNull();
    await device.idle();
    expect(targetsOf(library, '架空の保険')).toBeUndefined();
  });

  it.each([
    ['ない記録', () => Promise.resolve(crypto.randomUUID())],
    ['対象になれない種類', () => place(household, json('架空の音楽配信', 'contract'))],
    ['開けない記録', () => place(household, '{"壊れた')],
  ])('サーバーの返した移した先が%sなら、つながない', async (_what, forged) => {
    const productId = await forged();
    const car = crypto.randomUUID();
    await place(personal, json('架空の保険', 'contract', linkedTo(car)));
    mine.place({
      ...{ id: car, version: 2, changedAt: 1, deletedAt: null, record: null },
      movedTo: { vaultId: household.id, productId },
    } as Parameters<FakeLibraryServer['place']>[0]);
    const { library, device } = await phone();
    const entry = find(library, '架空の保険');
    // 外れることを、移す前に知らせる
    const { targets, unnamed, waiting } = cutLinks(library.state(), [entry], household.id);
    expect([targets, unnamed + waiting]).toEqual([[], 1]);
    expect(await library.move(entry, household.id)).toBeNull();
    await device.idle();
    expect(targetsOf(library, '架空の保険')).toBeUndefined();
  });

  it('応答が届かなくても、つなぎ直した契約が 1 つだけ残る', async () => {
    const car = await place(personal, json('架空の車', 'car'));
    await place(personal, json('架空の保険', 'contract', linkedTo(car)));
    const { library, device } = await phone();
    expect(await library.move(find(library, '架空の車'), household.id)).toBeNull();
    mine.lose('move');
    expect(await library.move(find(library, '架空の保険'), household.id)).toBeNull();
    await device.idle();
    expect([live(mine).length, live(shared).length]).toEqual([0, 2]);
    expect(targetsOf(library, '架空の保険')).toEqual([{ id: idOf(library, '架空の車') }]);
  });

  it('エージェントが付けて、まだ確かめていない印も、新しい ID を指す。外れたものの印は残さない', async () => {
    const car = await place(personal, json('架空の車', 'car'));
    const home = await place(personal, json('架空の家', 'home'));
    const unchecked = [`target:${car}`, `target:${home}`, 'note'];
    const agent = {
      ...{ name: '架空のエージェント', at: 1, action: 'edited', unchecked },
      before: { at: 1, items: [{ key: `target:${car}` }, { key: 'note', value: '前のメモ' }] },
    };
    await place(
      personal,
      json('架空の保険', 'contract', { ...linkedTo(car, home), note: '今', agent }),
    );
    const { library, device } = await phone();
    await library.move(find(library, '架空の車'), household.id);
    await library.move(find(library, '架空の保険'), household.id);
    await device.idle();
    const key = `target:${idOf(library, '架空の車')}`;
    expect(find(library, '架空の保険').product.agent).toMatchObject({
      unchecked: [key, 'note'],
      before: { at: 1, items: [{ key }, { key: 'note', value: '前のメモ' }] },
    });
  });
});

describe('まとめて移す', () => {
  const placeBoth = async () => {
    const car = await place(personal, json('架空の車', 'car'));
    await place(personal, json('架空の保険', 'contract', linkedTo(car)));
    await place(personal, json('架空のオイル', 'supply', linkedTo(car)));
    return car;
  };
  const NAMES = ['架空の保険', '架空のオイル', '架空の車'];

  it('契約を先に選んでいても、対象から移して、つないだままにする', async () => {
    await placeBoth();
    const { library, device } = await phone();
    const chosen = NAMES.map((name) => find(library, name));
    expect(cutLinks(library.state(), chosen, household.id)).toEqual({
      ...{ targets: [], unnamed: 0, waiting: 0, contracts: [], supplies: [] },
    });
    expect(await library.moveAll(chosen, household.id)).toEqual({
      ...{ moved: 3, left: [], problem: null },
    });
    await device.idle();
    const linked = [{ id: idOf(library, '架空の車') }];
    expect(targetsOf(library, '架空の保険')).toEqual(linked);
    expect(targetsOf(library, '架空のオイル')).toEqual(linked);
  });

  it('対象だけが移せなければ、切れると知らせていない契約も残す', async () => {
    const car = await placeBoth();
    await place(personal, json('ほかの契約', 'contract'));
    const { library, device } = await phone();
    const chosen = [...NAMES, 'ほかの契約'].map((name) => find(library, name));
    await place(personal, json('架空の車', 'car', { model: 'X' }), 2, car);
    const result = await library.moveAll(chosen, household.id);
    expect(result).toMatchObject({ moved: 1, problem: 'changed' });
    expect(result.left).toHaveLength(3);
    await device.idle();
    expect(targetsOf(library, '架空の保険')).toEqual([{ id: car }]);
    expect((await plainsOf(household)).map(({ name }) => name)).toEqual(['ほかの契約']);
  });

  it('途中で切れたら、残った契約は元のまま。つながってから移せば、つなぎ直る', async () => {
    const car = await placeBoth();
    const { library, device } = await phone();
    let count = 0;
    mine.before = (method) => {
      if (method === 'move' && (count += 1) === 2) mine.fail('move', 'daily-limit');
    };
    const chosen = NAMES.map((name) => find(library, name));
    expect(await library.moveAll(chosen, household.id)).toMatchObject({
      ...{ moved: 1, problem: 'daily-limit' },
    });
    await device.idle();
    expect(targetsOf(library, '架空の保険')).toEqual([{ id: car }]);
    const left = ['架空の保険', '架空のオイル'].map((name) => find(library, name));
    expect(cutLinks(library.state(), left, household.id)).toMatchObject({
      targets: [],
      unnamed: 0,
    });
    expect(await library.moveAll(left, household.id)).toMatchObject({ moved: 2 });
    await device.idle();
    expect(targetsOf(library, '架空の保険')).toEqual([{ id: idOf(library, '架空の車') }]);
  });
});

describe('移した対象が、移した先でまだ見えないとき', () => {
  const NAMES = ['架空の保険', '架空の車'];
  const kept = async ({ library, device }: Phone, car: string) => {
    const chosen = NAMES.map((name) => find(library, name));
    expect(cutLinks(library.state(), chosen, household.id).targets).toEqual([]);
    expect(await library.moveAll(chosen, household.id)).toEqual({
      ...{ moved: 1, left: [find(library, '架空の保険').id], problem: 'target-not-arrived' },
    });
    expect(targetsOf(library, '架空の保険')).toEqual([{ id: car }]);
    // 受け取った後なら、つながったまま移せる
    await library.sync({ fresh: true });
    await device.idle();
    expect(await library.moveAll([find(library, '架空の保険')], household.id)).toMatchObject({
      moved: 1,
    });
    await device.idle();
    expect(targetsOf(library, '架空の保険')).toEqual([{ id: idOf(library, '架空の車') }]);
  };
  const placeBoth = async () => {
    const car = await place(personal, json('架空の車', 'car'));
    await place(personal, json('架空の保険', 'contract', linkedTo(car)));
    return car;
  };

  it.each(['trouble', 'unreachable', 'too-many-requests'] as const)(
    '移す先を 1 度も受け取れていなければ (%s)、契約は移さずに残す',
    async (code) => {
      const car = await placeBoth();
      shared.fail('list', code);
      await kept(await phone(), car);
    },
  );

  it('対象を移した応答も、移した先の受け取りも失敗したら、契約は移さずに残す', async () => {
    const car = await placeBoth();
    const opened = await phone();
    mine.lose('move');
    shared.fail('list', 'trouble');
    await kept(opened, car);
  });
});

describe('移された契約の、送っていない変更', () => {
  /** つながらない間に対象を足した端末と、その間に契約と車を移して、車を直した端末 */
  const added = async () => {
    const car = await place(household, json('架空の車', 'car'));
    await place(household, json('架空の保険', 'contract'));
    const [away, near] = [await phone(), await phone()];
    offline(true);
    await edit(away.library, '架空の保険', { targets: [{ id: car }] });
    await away.device.idle();
    offline(false);
    for (const server of [mine, shared]) server.time += 1000;
    const moving = ['架空の車', '架空の保険'].map((name) => find(near.library, name));
    expect(await near.library.moveAll(moving, personal.id)).toMatchObject({ moved: 2 });
    await near.device.idle();
    await edit(near.library, '架空の車', { model: 'X' });
    await flush(near.library);
    await near.device.idle();
    return away;
  };
  const receive = async ({ library, device }: Phone) => {
    await library.sync({ fresh: true });
    await flush(library);
    await device.idle();
  };

  it('足した対象が移した先に届くまでは、付け替えずに待つ', async () => {
    const away = await added();
    mine.pageSize = 1;
    let lists = 0;
    mine.before = (method) => {
      if (method === 'list' && (lists += 1) >= 2) mine.fail('list', 'trouble');
    };
    await receive(away);
    mine.before = null;
    expect(away.library.state().entries).toContainEqual(
      expect.objectContaining({
        waiting: expect.objectContaining({ step: 'moved', how: 'wait' }) as unknown,
      }),
    );
    await receive(away);
    expect(find(away.library, '架空の保険').waiting).toBeNull();
    const linked = [{ id: idOf(away.library, '架空の車') }];
    expect(targetsOf(away.library, '架空の保険')).toEqual(linked);
    const sent = (await plainsOf(personal)).find(({ name }) => name === '架空の保険');
    expect(sent?.targets).toEqual(linked);
  });

  it('最後まで受け取っても対象がなければ、待ち続けずに付け替える', async () => {
    const away = await added();
    for (const [id, state] of mine.products) {
      if (state.version > 1) mine.products.delete(id);
    }
    await receive(away);
    await receive(away);
    expect(find(away.library, '架空の保険').waiting).toBeNull();
    expect(targetsOf(away.library, '架空の保険')).toBeUndefined();
  });

  const crossed = async (part: (library: Library) => Parameters<typeof input>[0]) => {
    const car = await place(household, json('架空の車', 'car'));
    const home = await place(household, json('架空の家', 'home'));
    await place(household, json('架空の保険', 'contract', linkedTo(car)));
    const [away, near] = [await phone(), await phone()];
    offline(true);
    await edit(away.library, '架空の保険', part(away.library));
    await away.device.idle();
    offline(false);
    const moving = ['架空の車', '架空の保険'].map((name) => find(near.library, name));
    expect(await near.library.moveAll(moving, personal.id)).toMatchObject({ moved: 2 });
    await near.device.idle();
    await away.library.sync({ fresh: true });
    await flush(away.library);
    await away.device.idle();
    return { ...away, near: near.library, car, home };
  };

  it('ほかの所だけを直していたら、移した先で付いている対象を、前の ID で上書きしない', async () => {
    const { library } = await crossed(() => ({ note: 'つながらない間のメモ' }));
    const sent = (await plainsOf(personal)).find(({ name }) => name === '架空の保険');
    expect(sent).toMatchObject({
      note: 'つながらない間のメモ',
      targets: [{ id: idOf(library, '架空の車') }],
    });
    expect(find(library, '架空の保険').waiting).toBeNull();
  });

  it('外していたら、移した先でも外れる。一緒に移らなかった対象は付かない', async () => {
    const { library } = await crossed((at) => ({
      targets: [{ id: idOf(at, '架空の家') }],
    }));
    const sent = (await plainsOf(personal)).find(({ name }) => name === '架空の保険');
    expect(sent?.targets).toBeUndefined();
    expect(targetsOf(library, '架空の保険')).toBeUndefined();
  });
});

describe('付け外し', () => {
  it('つながらなくても、登録・編集・詳細から付け外しでき、つながると送る', async () => {
    const car = await place(personal, json('架空の車', 'car'));
    const gone = crypto.randomUUID();
    await place(personal, json('架空の音楽配信', 'contract', linkedTo(gone, car)));
    const { library, device } = await phone();
    offline(true);
    const saved = await library
      .edit()
      .save(input({ kind: 'contract', name: '架空の保険', targets: [{ id: car }] }));
    expect(saved.status).toBe('saved');
    expect(targetsOf(library, '架空の保険')).toEqual([{ id: car }]);
    await edit(library, '架空の保険', { targets: [] });
    expect(targetsOf(library, '架空の保険')).toBeUndefined();
    expect(await library.entries.removeTarget(idOf(library, '架空の音楽配信'), gone)).toBeNull();
    expect(await library.entries.removeTarget(idOf(library, '架空の音楽配信'), gone)).toBe(
      'changed',
    );
    offline(false);
    await library.sync({ fresh: true });
    await flush(library);
    await device.idle();
    const sent = await plainsOf(personal);
    expect(sent.find(({ name }) => name === '架空の音楽配信')?.targets).toEqual([{ id: car }]);
  });

  it('2 台で別の対象を足したら、両方が残る', async () => {
    const [car, home] = [
      await place(personal, json('架空の車', 'car')),
      await place(personal, json('架空の家', 'home')),
    ];
    await place(personal, json('架空の保険', 'contract'));
    const [one, two] = [await phone(), await phone()];
    offline(true);
    await edit(one.library, '架空の保険', { targets: [{ id: car }] });
    await edit(two.library, '架空の保険', { targets: [{ id: home }] });
    offline(false);
    for (const { library } of [one, two]) {
      await library.sync({ fresh: true });
      await flush(library);
    }
    const sent = (await plainsOf(personal)).find(({ name }) => name === '架空の保険');
    expect(sent?.targets?.map(({ id }) => id).sort()).toEqual([car, home].sort());
  });

  it('直している間に完全に消えて、自分の保管庫へ登録し直すときは、前の保管庫の対象を持ち込まない', async () => {
    const car = await place(household, json('架空の車', 'car'));
    const id = await place(household, json('架空の保険', 'contract', linkedTo(car)));
    const { library, device } = await phone();
    const editor = library.edit(id);
    shared.place({
      ...{ id, version: 2, changedAt: 1, deletedAt: null, record: null },
    });
    await library.sync({ fresh: true });
    const again = toInput(editor.start);
    expect((await editor.save(again)).status).toBe('gone');
    expect((await editor.save(again)).status).toBe('saved');
    await flush(library);
    await device.idle();
    expect(find(library, '架空の保険').vaultId).toBe(personal.id);
    expect(targetsOf(library, '架空の保険')).toBeUndefined();
  });
});
