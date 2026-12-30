// 読めない形の記録を送らせようとする側。どの道でも送らず、端末の変更も残すか。人と製品は架空のもの
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import type * as Domain from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryApi } from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';
import type { Library, LibraryAccount, VaultAccess } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  names,
  newAccount,
  only,
} from './support/library.ts';
import { jpeg } from './support/photos.ts';

const { rules } = vi.hoisted(() => ({
  rules: {
    /** この文字を含む記録は、読み直せないことにする。中身は変えない */
    rejects: '',
    /** この文字を含む記録は、送る前の詰め直しで、読めない形に変わることにする */
    breaks: '',
    /** ファイルを替えると、読めない形に変わることにする */
    breaksFiles: false,
  },
}));

vi.mock('@torisetsu/domain/library', async (load) => {
  const domain = await load<typeof Domain>();
  const parseProduct: typeof domain.parseProduct = (json) =>
    rules.rejects && json.includes(rules.rejects)
      ? { status: 'invalid' }
      : domain.parseProduct(json);
  const fittedRecord: typeof domain.fittedRecord = (product) => {
    const fitted = domain.fittedRecord(product);
    return rules.breaks && JSON.stringify(fitted).includes(rules.breaks)
      ? { ...fitted, price: 1e300 }
      : fitted;
  };
  const replaceFiles: typeof domain.replaceFiles = (...given) => {
    const replaced = domain.replaceFiles(...given);
    return rules.breaksFiles ? { ...replaced, price: 1e300 } : replaced;
  };
  return { ...domain, parseProduct, fittedRecord, replaceFiles };
});

/** 直した内容の目印 */
const MARK = '目印の型番';

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;
let other: FakeDevice;

beforeEach(async () => {
  rules.rejects = '';
  rules.breaks = '';
  rules.breaksFiles = false;
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  other = new FakeDevice(server, ['hanako']);
});

const edit = (library: Library, part: Parameters<typeof input>[0]) => {
  const editor = library.edit(only(library).id);
  return editor.save({ ...toInput(editor.start), ...part });
};
const seenOf = (entry: ProductEntry): string => entry.waiting?.seen ?? expect.fail('待っていない');

async function registered(): Promise<Library> {
  const library = await device.open(hanako);
  await library.edit().save(input());
  await flush(library);
  return library;
}

/** つながらない間に直した */
async function waitingEdit(part: Parameters<typeof input>[0] = { model: MARK }) {
  const library = await registered();
  server.offline = true;
  await edit(library, part);
  await device.idle();
  server.offline = false;
  return library;
}

/** 目印の決まりを外して開き直すと、端末に残っている内容が見える */
async function reopened(): Promise<Library> {
  rules.rejects = '';
  rules.breaks = '';
  rules.breaksFiles = false;
  server.offline = true;
  return device.open(hanako);
}

describe('送り始めた後の「次」', () => {
  it('応答を失った後の直しが読めなければ断り、前に送った分はそのまま', async () => {
    const library = await registered();
    server.lose('put');
    await edit(library, { note: '1 回目' });
    await device.idle();
    const before = structuredClone(device.store.pending());
    expect(before).toHaveLength(1);
    rules.rejects = MARK;
    // 入力の確かめを通らない書類で、「次」に置く所まで届かせる
    const paper = { type: 'warranty' as const, name: MARK, pages: [jpeg()] };
    expect(await library.addDocument(only(library).id, paper)).toBe('unreadable');
    expect(device.store.pending()).toEqual(before);
    rules.rejects = '';
    await flush(library);
    expect(server.writes.size).toBe(2);
    expect(only(library)).toMatchObject({ product: { note: '1 回目' }, waiting: null });
    expect(only(library).product.documents).toEqual([]);
  });
});

/** つながらない間に写真を足した。写真を先に送るので、記録はまだ送り始めていない */
async function waitingPhoto() {
  const library = await registered();
  server.offline = true;
  const paper = { type: 'warranty' as const, name: MARK, pages: [jpeg()] };
  expect(await library.addDocument(only(library).id, paper)).toBeNull();
  await device.idle();
  server.offline = false;
  expect(device.store.pending()).toMatchObject([{ started: null }]);
  return library;
}

describe('送る直前', () => {
  it('読めなくなったものは、写真も記録も送らない。retry を重ねても、開き直しても残る', async () => {
    const library = await waitingPhoto();
    rules.rejects = MARK;
    await flush(library);
    for (let count = 0; count < 3; count += 1) {
      expect(only(library).waiting).toMatchObject({ step: 'refused', reason: 'unreadable' });
      expect(await library.retry(only(library).id, seenOf(only(library)))).toBeNull();
      await device.idle();
    }
    expect([server.writes.size, server.files.size]).toEqual([1, 0]);
    const again = await reopened();
    expect(only(again).product.documents).toMatchObject([{ name: MARK }]);
    expect(device.store.files.size).toBe(1);
    server.offline = false;
    expect(await again.discard(only(again).id, seenOf(only(again)))).toBeNull();
    await flush(again);
    expect([server.writes.size, server.files.size]).toEqual([1, 0]);
    expect(only(again)).toMatchObject({ waiting: null, product: { documents: [] } });
  });

  it('remove は、読めない直しを混ぜずに消す印だけを送る', async () => {
    const library = await waitingPhoto();
    rules.rejects = MARK;
    await flush(library);
    expect(await library.remove(only(library))).toBeNull();
    await flush(library);
    expect(server.sent.at(-1)).toMatchObject({ deleted: true, fileIds: [] });
    expect(server.writes.size).toBe(2);
  });

  it('90 日近くたってから送り直すものが読めなければ、送らずに残す', async () => {
    const library = await registered();
    server.fail('put');
    await edit(library, { model: MARK });
    await device.idle();
    const sent = server.sent.length;
    rules.rejects = MARK;
    device.skew = 100 * 24 * 60 * 60_000;
    await flush(library);
    expect(server.sent).toHaveLength(sent);
    expect((await reopened()).state().entries[0]?.product).toMatchObject({ model: MARK });
  });
});

describe('詰め直すと読めなくなる記録は、詰め直す前の形で残して送る', () => {
  const stillHeld = async () => {
    expect(only(await reopened())).toMatchObject({ locked: null, product: { model: MARK } });
  };

  it('世代が変わった後 (reconcile)', async () => {
    const library = await waitingEdit();
    server.rollBack(new Map(server.products));
    const [state] = [...server.products.values()];
    if (!state) throw new Error('記録がない');
    await server.write(
      hanako,
      state.id,
      2,
      JSON.stringify({
        ...{ format: 1, name: '戻された後の名前', warranties: [], documents: [], editedAt: 1 },
      }),
    );
    rules.breaks = MARK;
    await flush(library);
    expect(server.writes.size).toBe(0);
    await stillHeld();
  });

  it('ほかの端末が先に書いていて、送り直せなかった後 (version-conflict)', async () => {
    const library = await registered();
    server.fail('put');
    await edit(library, { model: MARK });
    await device.idle();
    const second = await other.open(hanako);
    await edit(second, { note: '相手のメモ' });
    await flush(second);
    rules.breaks = MARK;
    await flush(library);
    expect(server.writes.size).toBe(3);
    await stillHeld();
    const received = await new FakeDevice(server, ['hanako']).open(hanako);
    expect(received.state().unread).toBe(0);
  });

  it('90 日近くたった送り直し', async () => {
    const library = await registered();
    server.fail('put');
    await edit(library, { model: MARK });
    await device.idle();
    rules.breaks = MARK;
    device.skew = 100 * 24 * 60 * 60_000;
    await flush(library);
    expect(server.writes.size).toBe(1);
    await stillHeld();
  });
});

describe('ファイルを作り直すと読めなくなる記録', () => {
  it('元の書類のまま残して断り、作り直したファイルは残さない', async () => {
    const library = await waitingPhoto();
    const before = [...device.store.files.keys()];
    server.fail('registerFile', 'file-id-taken');
    rules.breaksFiles = true;
    await flush(library);
    expect(only(library).waiting).toMatchObject({ step: 'refused', reason: 'unreadable' });
    expect([...device.store.files.keys()]).toEqual(before);
    expect(server.writes.size).toBe(1);
    expect(only(await reopened())).toMatchObject({
      locked: null,
      product: { documents: [{ name: MARK }] },
    });
  });
});

describe('登録し直しと、書類', () => {
  it('登録し直す形が読めなければ断り、残した変更は消さない', async () => {
    const library = await waitingEdit();
    server.rollBack(new Map());
    await flush(library);
    expect(only(library).waiting).toMatchObject({ step: 'gone' });
    const before = structuredClone(device.store.pending());
    rules.rejects = MARK;
    expect(await library.registerAgain(only(library).id, seenOf(only(library)))).toBe('unreadable');
    await device.idle();
    expect(device.store.pending()).toEqual(before);
    expect(server.writes.size).toBe(0);
  });

  it('写真を足すと読めなくなるなら断り、記録もファイルも残さず送らない', async () => {
    const library = await registered();
    rules.rejects = MARK;
    const paper = { type: 'warranty' as const, name: MARK, pages: [jpeg()] };
    expect(await library.addDocument(only(library).id, paper)).toBe('unreadable');
    await device.idle();
    expect([device.store.pending().length, device.store.files.size]).toEqual([0, 0]);
    expect([server.files.size, server.writes.size]).toEqual([0, 1]);
  });
});

describe('新しい画面が書いた記録', () => {
  it('この画面の決まりで読めなくても、ほかの記録は送れる', async () => {
    const library = await registered();
    const json = { format: 99, name: '新しい形の記録', warranties: [], documents: [] };
    await server.write(hanako, crypto.randomUUID(), 1, JSON.stringify(json));
    await flush(library);
    await library.edit().save(input({ name: '次の記録' }));
    await flush(library);
    expect(server.writes.size).toBe(2);
    expect(names(library)).toContain('次の記録');
  });
});

describe('別の保管庫へ', () => {
  let shared: FakeLibraryServer;
  let household: OpenedVault;
  let account: LibraryAccount;

  const serverOf = (vaultId: string) => (vaultId === household.id ? shared : server);
  const api = (): LibraryApi => ({
    ...server.api,
    list: (vaultId, ...rest) => serverOf(vaultId).api.list(vaultId, ...rest),
    put: (vaultId, ...rest) => serverOf(vaultId).api.put(vaultId, ...rest),
    move: (vaultId, ...rest) => serverOf(vaultId).api.move(vaultId, ...rest),
  });
  const person = (accountId: string, name: string, isSelf: boolean) => ({
    ...{ accountId, name, isSelf, isOwner: isSelf, canChange: true, joinedAt: 1 },
  });
  const access = (canChange = true): ReadonlyMap<string, VaultAccess> =>
    new Map([
      [
        household.id,
        {
          ...{ paused: false, canChange, isOwned: true, name: 'みどり家' },
          people: [person('hanako', 'はなこ', true), person('taro', 'たろう', false)],
        },
      ],
    ]);

  beforeEach(async () => {
    shared = new FakeLibraryServer();
    server.destination = serverOf;
    shared.destination = serverOf;
    household = {
      id: crypto.randomUUID(),
      keyVersion: 1,
      key: await importVaultKey(generateVaultKey()),
    };
    account = { ...hanako, vaults: [...hanako.vaults, household] };
  });

  async function opened() {
    const library = device.tab({ api: api() });
    library.follow(access());
    library.open(account);
    await library.sync();
    await device.idle();
    return library;
  }

  it('移された先へ付け替える形が読めなければ、元の変更を残す', async () => {
    const library = await opened();
    await library.edit().save(input());
    await flush(library);
    const second = other.tab({ api: api() });
    second.follow(access());
    second.open(account);
    await second.sync();
    server.offline = true;
    await edit(library, { model: MARK });
    await device.idle();
    server.offline = false;
    expect(await second.move(only(second), household.id)).toBeNull();
    const before = structuredClone(device.store.pending());
    expect(before).toHaveLength(1);
    await library.sync();
    await device.idle();
    const entry = library.state().entries.find(({ waiting }) => waiting?.step === 'moved');
    if (!entry) throw new Error('移された記録がない');
    const mine = before.map((pending) => ({ mine: pending.mine }));
    rules.breaksFiles = true;
    expect(await library.followMove(entry.id, seenOf(entry))).toBe('unreadable');
    expect(device.store.pending()).toMatchObject(mine);
    rules.breaksFiles = false;
    expect(await library.followMove(entry.id, seenOf(entry))).toBeNull();
    await device.idle();
    expect(only(library).product).toMatchObject({ model: MARK });
  });

  it('移す形が読めない記録は移さず、まとめて移すときは残りを移す', async () => {
    const library = await opened();
    await library.edit().save(input({ name: MARK }));
    await library.edit().save(input({ name: 'ふつうの記録' }));
    await flush(library);
    rules.rejects = MARK;
    const bad = library.state().entries.find(({ product }) => product.name === MARK);
    if (!bad) throw new Error('ない');
    expect(await library.move(bad, household.id)).toBe('unreadable');
    expect(server.moves).toEqual([]);
    const result = await library.moveAll(library.state().entries, household.id);
    expect(result).toEqual({ moved: 1, left: [bad.id], problem: 'unreadable' });
    expect(server.moves).toHaveLength(1);
    expect(names(library)).toHaveLength(2);
  });

  it('送れない変更を自分だけの保管庫に入れる形が読めなければ、元の変更を残し、何も作らない', async () => {
    const library = await opened();
    await library.edit(undefined).save(input(), undefined, household.id);
    await flush(library);
    shared.offline = true;
    const editor = library.edit(only(library).id);
    await editor.save({ ...toInput(editor.start), model: MARK });
    await device.idle();
    shared.offline = false;
    const before = structuredClone(device.store.pending());
    expect(before).toHaveLength(1);
    rules.rejects = MARK;
    const entry = only(library);
    expect(await library.takeOut(entry.id, seenOf(entry))).toBe('unreadable');
    await device.idle();
    expect([server.writes.size, server.products.size]).toEqual([0, 0]);
    expect(device.store.pending()).toEqual(before);
  });
});
