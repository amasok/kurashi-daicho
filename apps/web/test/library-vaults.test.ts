// 保管庫が 2 つあるときと、保管庫の鍵の版が進んだとき (docs/stage-5.md)。製品は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import { type Bytes, generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import { filesInUse, type Product } from '@torisetsu/domain/library';
import {
  type LibraryApi,
  LibraryError,
  type LibraryErrorCode,
  type Pending,
} from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import { shownVaultOf } from '../src/contexts/library/application/state.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  names,
  newAccount,
  only,
} from './support/library.ts';
import { jpeg } from './support/photos.ts';

const newVault = async (): Promise<OpenedVault> => ({
  id: crypto.randomUUID(),
  keyVersion: 1,
  key: await importVaultKey(generateVaultKey()),
});

/** 記録の鍵を導けない鍵 */
const brokenKey = () =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);

const entryOf = (library: Library, id: string) => {
  const entry = library.state().entries.find((found) => found.id === id);
  return entry ?? expect.fail('製品がない');
};

async function edit(library: Library, id: string, part: Parameters<typeof input>[0]) {
  const editor = library.edit(id);
  expect(await editor.save({ ...toInput(editor.start), ...part })).toMatchObject({
    status: 'saved',
  });
}

const addPhoto = (library: Library, id: string) =>
  library.addDocument(id, { type: 'warranty', name: '保証書', pages: [jpeg()] });

describe('2 つの保管庫', () => {
  /** 1 つの保管庫だけのサーバーを、保管庫ごとに置く */
  let mine: FakeLibraryServer;
  let shared: FakeLibraryServer;
  let account: LibraryAccount;
  let device: FakeDevice;
  let personal: OpenedVault;
  let household: OpenedVault;

  const serverOf = (vaultId: string) => (vaultId === household.id ? shared : mine);
  const holding = (fileId: string) => (shared.files.has(fileId) ? shared : mine);
  const api = (): LibraryApi => ({
    ...mine.api,
    list: (vaultId, ...rest) => serverOf(vaultId).api.list(vaultId, ...rest),
    put: (vaultId, ...rest) => serverOf(vaultId).api.put(vaultId, ...rest),
    purge: (vaultId, ...rest) => serverOf(vaultId).api.purge(vaultId, ...rest),
    registerFile: (vaultId, ...rest) => serverOf(vaultId).api.registerFile(vaultId, ...rest),
    arrivedChunks: (id) => holding(id).api.arrivedChunks(id),
    putChunk: (id, ...rest) => holding(id).api.putChunk(id, ...rest),
    chunk: (id, ...rest) => holding(id).api.chunk(id, ...rest),
    removeFile: (id) => holding(id).api.removeFile(id),
  });

  beforeEach(async () => {
    [mine, shared] = [new FakeLibraryServer(), new FakeLibraryServer()];
    [personal, household] = [await newVault(), await newVault()];
    account = { accountId: 'hanako', remembered: true, vaults: [personal, household] };
    device = new FakeDevice(mine, ['hanako']);
  });

  /** それぞれに製品を 1 つ置いて、受け取り終わった画面 */
  async function openBoth(at = device, vaults = account.vaults) {
    const product = async (server: FakeLibraryServer, vault: OpenedVault, name: string) => {
      const [id, documents] = [crypto.randomUUID(), []];
      const json = JSON.stringify({ format: 1, name, warranties: [], documents, editedAt: 1 });
      await server.write({ ...account, vaults: [vault] }, id, 1, json);
      return id;
    };
    const ids = [
      await product(mine, personal, '自分の製品'),
      await product(shared, household, '共有の製品'),
    ] as const;
    const library = at.tab({ api: api() });
    library.open({ ...account, vaults });
    await library.sync();
    await at.idle();
    return { library, ids };
  }

  /** 決めた要求を、決めた理由で断り続ける */
  function refuse(server: FakeLibraryServer, method: keyof LibraryApi, code: LibraryErrorCode) {
    server.before = (called) => {
      if (called === method) throw new LibraryError(code);
    };
  }

  it('どちらも受け取り、直したものは、それぞれの保管庫へ送る', async () => {
    const { library, ids } = await openBoth();
    expect(names(library)).toEqual(['共有の製品', '自分の製品']);
    for (const id of ids) await edit(library, id, { model: 'RC-55K' });
    await flush(library);
    expect([...mine.products.keys()]).toEqual([ids[0]]);
    expect([...shared.products.keys()]).toEqual([ids[1]]);
    expect(library.state()).toMatchObject({ unsent: 0, problem: null, sendProblem: null });
  });

  it('新しいものは選んだ保管庫へ入れ、次もそこを選んでおく。ない保管庫なら、ほかへ入れない', async () => {
    const { library } = await openBoth();
    expect(library.state()).toMatchObject({
      vaults: [
        { id: personal.id, isPersonal: true },
        { id: household.id, isPersonal: false },
      ],
      lastVault: null,
    });
    const add = (name: string, vaultId?: string) =>
      library.edit().save(input({ name }), undefined, vaultId);
    expect(await add('共有の車', household.id)).toMatchObject({ status: 'saved' });
    await flush(library);
    expect([mine.products.size, shared.products.size]).toEqual([1, 2]);
    expect(library.state().lastVault).toBe(household.id);
    expect(await add('自分の車', crypto.randomUUID())).toMatchObject({ status: 'failed' });
    expect(await add('自分の車')).toMatchObject({ status: 'saved' });
    await flush(library);
    expect([mine.products.size, shared.products.size]).toEqual([2, 2]);
  });

  describe('変わった保管庫だけを受け取る', () => {
    /** 保管庫ごとに、一覧を聞いた回数 */
    const counting = () => {
      const asked = { mine: 0, shared: 0 };
      mine.before = (method) => method === 'list' && (asked.mine += 1);
      shared.before = (method) => method === 'list' && (asked.shared += 1);
      return asked;
    };
    const latestOf = (change: number) => new Map([[household.id, change]]);

    it('進んでいない共有の保管庫は聞かない。自分だけの保管庫は、いつも聞く', async () => {
      const { library } = await openBoth();
      const asked = counting();
      await library.sync({ latest: latestOf(1) });
      expect(asked).toEqual({ mine: 1, shared: 0 });
      await library.sync({ latest: latestOf(2) });
      expect(asked).toEqual({ mine: 2, shared: 1 });
      // 番号が分からなければ、聞く
      await library.sync({ latest: new Map() });
      await library.sync();
      expect(asked).toEqual({ mine: 4, shared: 3 });
    });

    it('サーバーを前の時点に戻した後は、番号が同じでも聞く', async () => {
      const { library } = await openBoth();
      mine.generation += 1;
      const asked = counting();
      await library.sync({ latest: latestOf(1) });
      expect(asked.shared).toBe(1);
    });

    it('自分だけの保管庫を受け取れなければ、世代を比べられないので聞く', async () => {
      const { library } = await openBoth();
      let asked = 0;
      refuse(mine, 'list', 'trouble');
      shared.before = (method) => method === 'list' && (asked += 1);
      await library.sync({ latest: latestOf(1) });
      expect(asked).toBe(1);
    });

    it('送った後は、書いた保管庫だけを受け取る', async () => {
      const { library, ids } = await openBoth();
      const asked = counting();
      await edit(library, ids[1], { model: 'RC-55K' });
      await device.idle();
      expect(asked).toEqual({ mine: 0, shared: 1 });
    });
  });

  it('絞った保管庫と最後に登録した保管庫を端末に覚え、隠れる保管庫に登録したら絞るのをやめる', async () => {
    const { library } = await openBoth();
    expect(library.state()).toMatchObject({ shownVault: null, lastVault: null });
    library.prefer({ shownVault: household.id });
    await library.edit().save(input({ name: '共有の車' }), undefined, household.id);
    const { library: again } = await openBoth();
    expect(again.state()).toMatchObject({ shownVault: household.id, lastVault: household.id });
    expect(shownVaultOf(again.state())?.id).toBe(household.id);
    await again.edit().save(input({ name: '自分の車' }), undefined, personal.id);
    expect(again.state()).toMatchObject({ shownVault: null, lastVault: personal.id });
    expect((await openBoth()).library.state().shownVault).toBeNull();
    // 開けない保管庫では、絞らない
    again.prefer({ shownVault: crypto.randomUUID() });
    expect(shownVaultOf(again.state())).toBeNull();
  });

  it.each<[string, () => FakeLibraryServer, string, LibraryErrorCode]>([
    ['自分用', () => mine, '共有の製品', 'trouble'],
    ['自分用', () => mine, '共有の製品', 'closed'],
    ['共有のほう', () => shared, '自分の製品', 'trouble'],
    ['共有のほう', () => shared, '自分の製品', 'closed'],
  ])(
    '%s を受け取れなくても、もう片方を受け取って送る: %s %s',
    async (_which, broken, name, code) => {
      refuse(broken(), 'list', code);
      const { library, ids } = await openBoth();
      expect(names(library)).toEqual([name]);
      expect(library.state()).toMatchObject({ status: 'open', problem: code });
      const [id, server] = broken() === mine ? [ids[1], shared] : [ids[0], mine];
      await edit(library, id, { model: 'RC-55K' });
      await device.idle();
      expect(server.products.get(id)?.version).toBe(2);

      // 直れば、受け取れる
      broken().before = null;
      expect(await library.sync()).toBeNull();
      expect(names(library)).toHaveLength(2);
      expect(library.state().problem).toBeNull();
    },
  );

  it('片方を受け取れなくても、前から残っている送信待ちを送る', async () => {
    const { library, ids } = await openBoth();
    [mine.offline, shared.offline] = [true, true];
    await edit(library, ids[1], { model: 'RC-55K' });
    await device.idle();
    [mine.offline, shared.offline] = [false, false];
    refuse(mine, 'list', 'trouble');
    await library.sync();
    await device.idle();
    expect(shared.products.get(ids[1])?.version).toBe(2);
  });

  it('片方の鍵が壊れていても、もう片方の送信待ちを書き出せる', async () => {
    const { library, ids } = await openBoth();
    [mine.offline, shared.offline] = [true, true];
    for (const id of ids) await edit(library, id, { model: 'RC-55K' });
    await device.idle();
    const vaults = [{ ...personal, key: await brokenKey() }, household];
    const { json } = await exportedBy(await library.exportLeft('hanako', vaults));
    expect(json).toContain('共有の製品');
  });

  it('覚えない端末で開き直して、片方を開けなくなったら、その送信待ちを数えて残す', async () => {
    const forgetful = { ...account, remembered: false };
    const { library, ids } = await openBoth();
    library.open(forgetful);
    await library.sync();
    [mine.offline, shared.offline] = [true, true];
    await edit(library, ids[0], { model: 'RC-55K' });
    await device.idle();
    const broken = { ...personal, keyVersion: 2, key: await brokenKey() };
    library.open({ ...forgetful, vaults: [broken, household] });
    await library.sync();
    expect(library.state().unsent).toBe(1);
    const { json, revisions } = await exportedBy(library.exportOpened());
    expect(json).toContain('自分の製品');
    expect(revisions).toEqual(library.openedRevisions());

    [mine.offline, shared.offline] = [false, false];
    library.open(forgetful);
    await library.sync();
    await device.idle();
    expect(mine.products.get(ids[0])?.version).toBe(2);
    expect(library.state().unsent).toBe(0);
  });

  it('どちらも使えないときだけ、使えないと出す', async () => {
    refuse(mine, 'list', 'closed');
    refuse(shared, 'list', 'closed');
    const { library } = await openBoth();
    expect(library.state().status).toBe('unavailable');
    // 片方だけが直った
    mine.before = null;
    await library.sync();
    expect(library.state()).toMatchObject({ status: 'open', problem: 'closed' });
  });

  it.each<LibraryErrorCode>(['unreachable', 'unauthenticated', 'too-many-requests'])(
    'どの保管庫でも同じ理由なら、そこで止める: %s',
    async (code) => {
      refuse(mine, 'list', code);
      const { library } = await openBoth();
      expect(shared.lists).toEqual([]);
      expect(library.state().problem).toBe(code);
    },
  );

  it.each<LibraryErrorCode>(['trouble', 'closed', 'vault-key-changed', 'storage-full'])(
    '自分用へ送れなくても、共有のほうへは送る: %s',
    async (code) => {
      const { library, ids } = await openBoth();
      refuse(mine, 'put', code);
      for (const id of ids) await edit(library, id, { model: 'RC-55K' });
      await device.idle();
      expect(shared.products.get(ids[1])?.version).toBe(2);
      expect(entryOf(library, ids[0]).waiting).not.toBeNull();
    },
  );

  it('片方が送り直しても変わらない理由で止まっていても、もう片方は後で送り直す', async () => {
    const { library, ids } = await openBoth();
    refuse(mine, 'put', 'closed');
    await edit(library, ids[0], { model: 'RC-55K' });
    await device.idle();
    expect(device.timers.size).toBe(0);
    shared.fail('put', 'trouble');
    await edit(library, ids[1], { model: 'RC-55K' });
    await device.idle();
    expect(shared.products.get(ids[1])?.version).toBe(1);
    await device.retry();
    expect(shared.products.get(ids[1])?.version).toBe(2);
  });

  it('片方の写真が送れずに止まっていても、もう片方の写真は送る', async () => {
    const { library, ids } = await openBoth();
    refuse(mine, 'registerFile', 'trouble');
    expect(await addPhoto(library, ids[0])).toBeNull();
    await device.idle();
    expect(await addPhoto(library, ids[1])).toBeNull();
    await device.idle();
    expect([mine.files.size, shared.files.size]).toEqual([0, 1]);
    expect(entryOf(library, ids[1]).waiting).toBeNull();

    // 間を空けている間は送らず、空け終わったら送る
    mine.before = null;
    await device.retry();
    expect(library.state()).toMatchObject({ unsent: 0, sendProblem: null });
  });

  it('いつも切れる写真が片方にあっても、もう片方の写真は、次の機会に送る', async () => {
    const { library, ids } = await openBoth();
    refuse(mine, 'registerFile', 'unreachable');
    [mine.offline, shared.offline] = [true, true];
    for (const id of ids) expect(await addPhoto(library, id)).toBeNull();
    await device.idle();
    [mine.offline, shared.offline] = [false, false];
    await library.sync({ resend: true });
    await device.idle();
    await device.retry();
    expect(entryOf(library, ids[1]).waiting).toBeNull();
    expect(entryOf(library, ids[0]).waiting).toMatchObject({ step: 'send' });
  });

  it.each<LibraryErrorCode>(['trouble', 'unreachable', 'file-missing'])(
    '「端末に置く」は、片方の書類を取れなくても、もう片方を取りに行く: %s',
    async (code) => {
      const { library, ids } = await openBoth();
      for (const id of ids) expect(await addPhoto(library, id)).toBeNull();
      await flush(library);
      const other = new FakeDevice(mine, ['hanako']);
      const second = other.tab({ api: api() });
      second.open(account);
      await second.sync();
      [mine.offline, shared.offline] = [true, true];
      for (const id of ids) expect(await second.placeOnDevice(id, true)).toBeNull();
      await other.idle();
      [mine.offline, shared.offline] = [false, false];
      refuse(mine, 'chunk', code);
      await second.sync({ resend: true });
      await other.idle();
      const placed = filesInUse(entryOf(second, ids[1]).product as Product);
      expect([...second.state().device.files.keys()]).toEqual(placed.map(({ id }) => id));
      expect(second.state().placeProblem).not.toBeNull();
    },
  );

  describe('説明書と写真を取りに行く間隔', () => {
    const PDF: Bytes = new TextEncoder().encode('%PDF-1.7\n架空の説明書');
    const urlOf = (at: number) => `https://manuals.example.com/${String(at)}.pdf`;

    /** どちらの保管庫にも、エージェントが渡した URL がある */
    async function openWaiting(prepare: () => void) {
      for (const [at, [server, vault]] of [
        [mine, personal] as const,
        [shared, household] as const,
      ].entries()) {
        const manual = { status: 'found', url: urlOf(at), documentId: crypto.randomUUID() };
        const product = { format: 1, name: `製品${String(at)}`, warranties: [], documents: [] };
        const json = JSON.stringify({ ...product, manual, editedAt: 1 });
        await server.write({ ...account, vaults: [vault] }, crypto.randomUUID(), 1, json);
        mine.sources.set(urlOf(at), () => PDF);
      }
      prepare();
      const library = device.tab({ api: api() });
      library.open(account);
      await library.sync();
      await device.idle();
      return library;
    }
    const fetched = (library: Library) =>
      library
        .state()
        .entries.filter(({ product }) => product.documents.length > 0)
        .map(({ product }) => product.name);

    it('片方の保管庫だけの理由で止まっても、もう片方は、すぐに取りに行ける', async () => {
      const library = await openWaiting(() => {
        refuse(mine, 'registerFile', 'closed');
      });
      expect(fetched(library)).toEqual(['製品1']);
      // 自分用は、つながり直すまで待つ。共有のほうに後から来たものは、待たせない
      const manual = { status: 'found', url: urlOf(1), documentId: crypto.randomUUID() };
      const json = { format: 1, name: '後の製品', warranties: [], documents: [], editedAt: 1 };
      await shared.write(
        { ...account, vaults: [household] },
        ...([crypto.randomUUID(), 1, JSON.stringify({ ...json, manual })] as const),
      );
      const before = mine.fetched.length;
      await library.sync({ fresh: true });
      await device.idle();
      expect(fetched(library).sort()).toEqual(['後の製品', '製品1']);
      expect(mine.fetched).toHaveLength(before + 1);
      expect(library.state().manualProblem).toBe('closed');
    });

    it.each<LibraryErrorCode>(['daily-limit', 'too-many-requests'])(
      '1 人の分の上限なら、もう片方も待ち、時刻が来たら両方を取りに行く: %s',
      async (code) => {
        const library = await openWaiting(() => {
          mine.fail('manual', code);
        });
        expect(fetched(library)).toEqual([]);
        expect(device.timers.size).toBe(1);
        await device.retry();
        expect(fetched(library).sort()).toEqual(['製品0', '製品1']);
      },
    );
  });

  it.each([
    ['自分用', 0],
    ['共有のほう', 1],
  ])(
    '%s を開けなくても、もう片方を使える。新しい製品を、ほかの保管庫に入れない',
    async (_n, at) => {
      const key = await brokenKey();
      const vaults = account.vaults.map((vault, index) =>
        index === at ? { ...vault, key } : vault,
      );
      const { library } = await openBoth(device, vaults);
      expect(names(library)).toEqual([at === 0 ? '共有の製品' : '自分の製品']);
      expect(library.state()).toMatchObject({ status: 'open', problem: 'trouble' });
      const saved = await library.edit().save(input());
      expect(saved).toMatchObject(at === 0 ? { problem: 'trouble' } : { status: 'saved' });
      await device.idle();
      expect(shared.products.size).toBe(1);
      // 残っているものがないとは言い切れない
      expect(await library.flush()).toBe(false);
    },
  );
});

describe('保管庫の鍵の版が進んだとき', () => {
  let server: FakeLibraryServer;
  let hanako: LibraryAccount;
  let device: FakeDevice;
  /** 新しい鍵と、前の鍵を持つ */
  let renewed: LibraryAccount;
  /** 新しい鍵だけを持つ */
  let latest: LibraryAccount;

  beforeEach(async () => {
    server = new FakeLibraryServer();
    hanako = await newAccount('hanako');
    device = new FakeDevice(server, ['hanako']);
    const [vault] = hanako.vaults;
    if (!vault) throw new Error('保管庫がない');
    const next = { ...(await newVault()), id: vault.id, keyVersion: 2 };
    latest = { ...hanako, vaults: [next] };
    renewed = { ...hanako, vaults: [{ ...next, previous: [{ keyVersion: 1, key: vault.key }] }] };
  });

  async function opened(account = hanako, at = device) {
    const library = await at.open(account);
    if (library.state().entries.length === 0) {
      await library.edit().save(input());
      await flush(library);
    }
    return library;
  }
  const reopen = async (library: Library, account: LibraryAccount) => {
    library.open(account);
    await library.sync();
    await device.idle();
  };
  const keyVersions = () => server.sent.map(({ keyVersion }) => keyVersion);

  it('前の鍵の送信待ちを、新しい鍵で暗号化し直して 1 回だけ書く', async () => {
    const library = await opened();
    const { id } = only(library);
    server.offline = true;
    await edit(library, id, { model: 'RC-55K' });
    await library.edit().save(input({ name: '足した製品' }));
    await device.idle();
    [server.offline, server.keyVersion] = [false, 2];
    await reopen(library, renewed);
    expect(library.state()).toMatchObject({ unsent: 0, sendProblem: null });
    expect([...server.products.values()].map(({ version }) => version).sort()).toEqual([1, 2]);
    // 新しい鍵だけの端末でも、書き直されたものを読める
    const other = await new FakeDevice(server, ['hanako']).open(latest);
    expect(entryOf(other, id).product).toMatchObject({ model: 'RC-55K' });
    expect(names(other)).toHaveLength(2);
  });

  it('捨てるかを確かめている間に、新しい鍵で暗号化し直して送り始めても、見せた分は消す', async () => {
    const library = await opened();
    const { id } = only(library);
    server.keyVersion = 2;
    await edit(library, id, { model: 'RC-55K' });
    await device.idle();
    expect(device.store.pending()).toMatchObject([{ mine: { keyVersion: 1 }, started: null }]);
    const seen = library.openedRevisions();
    server.fail('put');
    await reopen(library, renewed);
    expect(device.store.pending()).toMatchObject([
      { mine: { keyVersion: 2 }, started: { generation: 1 } },
    ]);
    expect(library.openedRevisions()).toEqual(seen);
    // その後で直したものは、見せていない
    server.offline = true;
    await edit(library, id, { model: 'RC-60K' });
    await device.idle();
    await library.discardLeft('hanako', seen);
    expect(device.store.pending()).toHaveLength(1);
    await library.discardLeft('hanako', library.openedRevisions());
    expect(device.store.pending()).toEqual([]);
  });

  it('新しい鍵がまだなければ、脇に置かずに待ち、届いたら送る', async () => {
    const library = await opened();
    const { id } = only(library);
    server.keyVersion = 2;
    await edit(library, id, { model: 'RC-55K' });
    await device.idle();
    expect(only(library).waiting).toMatchObject({ step: 'send' });
    expect(library.state()).toMatchObject({ unsent: 1, sendProblem: 'vault-key-changed' });
    // 続けて送り直さず、間を空ける
    expect(server.sent.filter(({ baseVersion }) => baseVersion === 1)).toHaveLength(1);
    expect(device.timers.size).toBe(1);

    await reopen(library, renewed);
    expect(only(library)).toMatchObject({ waiting: null, product: { model: 'RC-55K' } });
    expect(server.products.get(id)).toMatchObject({ version: 2, keyVersion: 2 });
  });

  it('前の鍵で送った結果が分からなければ、同じ送信の ID で先に確かめ、2 回は書かない', async () => {
    const library = await opened();
    const { id } = only(library);
    server.lose('put');
    await edit(library, id, { model: 'RC-55K' });
    await device.idle();
    server.keyVersion = 2;
    await reopen(library, renewed);
    expect(only(library)).toMatchObject({ waiting: null, version: 2 });
    expect(server.products.get(id)).toMatchObject({ version: 2, keyVersion: 1 });
    const [first, again] = server.sent.slice(-2);
    expect(again?.writeId).toBe(first?.writeId);
  });

  it('前の鍵で送ったものが届いていなければ、その後の編集も含めて、新しい鍵で送る', async () => {
    const library = await opened();
    const { id } = only(library);
    server.fail('put');
    await edit(library, id, { model: 'RC-55K' });
    await device.idle();
    server.offline = true;
    await edit(library, id, { maker: '架空電機' });
    await device.idle();
    [server.offline, server.keyVersion] = [false, 2];
    await reopen(library, renewed);
    expect(only(library)).toMatchObject({
      waiting: null,
      product: { model: 'RC-55K', maker: '架空電機' },
    });
    expect(server.products.get(id)).toMatchObject({ version: 2, keyVersion: 2 });
    const ids = server.sent.map(({ writeId, keyVersion }) => `${writeId} ${String(keyVersion)}`);
    // 同じ送信の ID を、違う鍵の中身に使わない
    expect(new Set(server.sent.map(({ writeId }) => writeId)).size).toBe(new Set(ids).size);
  });

  it('送り始めた分が書けていたら、「次」の編集だけを新しい鍵で送る', async () => {
    const library = await opened();
    const { id } = only(library);
    server.lose('put');
    await edit(library, id, { model: 'RC-55K' });
    await device.idle();
    server.offline = true;
    await edit(library, id, { maker: '架空電機' });
    await device.idle();
    [server.offline, server.keyVersion] = [false, 2];
    await reopen(library, renewed);
    expect(server.products.get(id)).toMatchObject({ version: 3, keyVersion: 2 });
    expect(keyVersions().at(-1)).toBe(2);
    expect(only(library)).toMatchObject({ waiting: null, product: { maker: '架空電機' } });
  });

  it('写真のある送信待ちは、ファイルを送り直さずに、記録だけを暗号化し直す', async () => {
    const library = await opened();
    const { id } = only(library);
    server.fail('put');
    expect(await addPhoto(library, id)).toBeNull();
    await device.idle();
    const chunks = server.putChunks.length;
    server.keyVersion = 2;
    await reopen(library, renewed);
    expect(chunks).toBeGreaterThan(0);
    expect(server.putChunks).toHaveLength(chunks);
    expect(only(library)).toMatchObject({ waiting: null, unsentFiles: [] });
  });

  it('覚えない端末のメモリの送信待ちも、失わずに送る', async () => {
    const library = await opened({ ...hanako, remembered: false });
    server.offline = true;
    await edit(library, only(library).id, { model: 'RC-55K' });
    await device.idle();
    [server.offline, server.keyVersion] = [false, 2];
    await reopen(library, { ...renewed, remembered: false });
    expect(only(library)).toMatchObject({ waiting: null, product: { model: 'RC-55K' } });
  });

  it('前の鍵の控えは、前の鍵で開く。鍵がまだ届かなくても、控えを捨てずに待つ', async () => {
    await opened();
    server.offline = true;
    server.keyVersion = 2;
    const waiting = await device.open(latest);
    expect(waiting.state()).toMatchObject({ entries: [], unread: 1 });
    expect(device.store.held()).toHaveLength(1);

    const library = await device.open(renewed);
    expect(only(library)).toMatchObject({ locked: null, product: { name: 'ほしぞら炊飯器' } });
    expect(library.state().unread).toBe(0);
  });

  it('新しい鍵の控えと、後から届いた読めない版があっても、鍵のないタブが控えを捨てない', async () => {
    server.keyVersion = 2;
    const { id } = only(await opened(renewed));
    const [copy] = device.store.held();
    const unread = { generation: 1, state: { id, version: 9, change: 9, changedAt: 1 } };
    const record = new Uint8Array(40);
    const vault = [...device.store.vaults.values()][0];
    vault?.products.set(id, {
      ...{ id, copy: copy?.copy ?? null },
      unread: { ...unread, state: { ...unread.state, keyVersion: 1, record, deletedAt: null } },
    });
    server.offline = true;
    const before = structuredClone(device.store.held());
    expect((await device.open(hanako)).state()).toMatchObject({ entries: [], unread: 1 });
    expect(device.store.held()).toEqual(before);
  });

  it('新しい鍵の版を受け取ったタブがあっても、前の鍵だけのタブは、読めない版の上に書かない', async () => {
    const old = await opened();
    const { id } = only(old);
    server.offline = true;
    await edit(old, id, { model: '自分の型番' });
    await device.idle();
    [server.offline, server.keyVersion] = [false, 2];
    const theirs = { ...only(old).product, model: '相手の型番', maker: '架空電機' };
    await server.write(latest, id, 2, JSON.stringify(theirs));
    const renewedTab = await device.open(renewed);
    expect(only(renewedTab).waiting).toMatchObject({ step: 'choose' });
    await device.idle();

    expect(only(old)).toMatchObject({ locked: 'unread', product: { model: '自分の型番' } });
    expect(await old.remove(only(old))).toBe('locked');
    await flush(renewedTab);
    expect(server.products.get(id)?.version).toBe(2);
    expect(only(renewedTab).waiting).toMatchObject({ step: 'choose', theirs });
  });

  it('前の版の鍵で開き直しても、新しい鍵の送信待ちを、前の鍵で作り直さない', async () => {
    server.keyVersion = 2;
    const forgetful = { ...renewed, remembered: false };
    const library = await opened(forgetful);
    server.offline = true;
    await edit(library, only(library).id, { model: 'RC-55K' });
    await device.idle();
    server.offline = false;
    const sent = server.sent.length;
    await reopen(library, { ...hanako, remembered: false });
    expect(server.sent.slice(sent).filter(({ keyVersion }) => keyVersion === 1)).toEqual([]);
    await reopen(library, forgetful);
    expect(only(library)).toMatchObject({ waiting: null, product: { model: 'RC-55K' } });
  });

  it('前の鍵の送信待ちを、鍵がなければ触らずに残し、前の鍵で書き出せる', async () => {
    const library = await opened();
    server.offline = true;
    await edit(library, only(library).id, { model: 'RC-55K' });
    await device.idle();
    const before = structuredClone(device.store.pending());
    [server.offline, server.keyVersion] = [false, 2];
    const waiting = await device.open(latest);
    expect(waiting.state().unsent).toBe(1);
    expect(device.store.pending()).toEqual(before);
    const { json } = await exportedBy(await waiting.exportLeft('hanako', renewed.vaults));
    expect(json).toContain('RC-55K');
  });
});

it('前の版の画面が端末に置いた控えと送信待ちを、消さずに開いて送る', async () => {
  // 鍵を 1 つしか持てなかった画面 (81d4e31) が書いたもの。形を変えたら、ここで気付く
  const bytes = (base64: string): Bytes => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const vaultId = '11111111-2222-4333-8444-555555555555';
  const id = 'beb6677d-5b2f-4621-8f50-7afcbbe179b8';
  const record = bytes(
    'Ae/FHF9S2A+phrtcnvtvNSGSWraBXPH2R9WIU5UBpE8d5X8e7P2SlepZjWMHzKexBJvHCEGgjLT0zUnjQoPBYERm5QdlNaOq32nsPIM3AhWl2emT9cUmnuUM+1egw7/95RPwozLYG24vtqMCYKuDnBoIKY4RWicL512tDyiVCUY=',
  );
  const mine = bytes(
    'AWb42GsWRoA+BjC2H9s7z8Xd9hRMI7jG0hPVcdE9Si+z46rF5HDAYA0h2DDPObdoAn+zeG3AuRIsTyhzi1ji0xjc7FkAcIRmXIKo/xqJNj/QMjqf8XqUBvyGBpLChWjmhblsVqZsGCqztPh9AhJ5MleiinH6l9f2GjocL4rR226zbWHOmamNCQ095Q/HZRlRCg==',
  );
  const time = 1_800_000_000_000;
  const state = { id, version: 1, changedAt: time, keyVersion: 1, record, deletedAt: null };
  const pending: Pending = {
    revision: '8a31e5c8-4c27-4d98-9fb0-8e031ded032f',
    base: { generation: 1, version: 1, keyVersion: 1, record },
    mine: {
      ...{ version: 2, keyVersion: 1, record: mine },
      writeId: 'b28ff6a8-130a-4dcc-8ec4-152607a82845',
    },
    ...{ started: { at: time, generation: 1 }, next: null, review: false, refused: null },
    files: [],
  };
  const server = new FakeLibraryServer();
  server.place(state);
  const device = new FakeDevice(server, ['hanako']);
  device.store.vaults.set(`hanako ${vaultId}`, {
    position: { generation: 1, after: 1, complete: true },
    products: new Map([
      [id, { id, copy: { generation: 1, state: { ...state, change: 1 } }, unread: null }],
    ]),
  });
  device.store.outbox.set(`hanako ${vaultId} ${id}`, pending);

  const key = await importVaultKey(
    Uint8Array.from({ length: 32 }, (_, index) => index + 1) as never,
  );
  const vaults = [{ id: vaultId, keyVersion: 1, key }];
  server.offline = true;
  const library = await device.open({ accountId: 'hanako', remembered: true, vaults });
  expect(only(library)).toMatchObject({
    product: { name: 'ほしぞら炊飯器', model: 'RC-55K' },
    waiting: { step: 'send' },
  });
  expect(device.store.pending()).toEqual([pending]);
  server.offline = false;
  await flush(library);
  expect(server.sent.map(({ writeId }) => writeId)).toEqual([pending.mine.writeId]);
  expect(only(library)).toMatchObject({ version: 2, waiting: null });
});
