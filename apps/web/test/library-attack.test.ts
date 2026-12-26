// 製品の application を、競争・おかしなサーバー・上限・入力の境目で壊しにいく。製品は架空のもの
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { httpClient } from '../src/contexts/identity/infrastructure/http.ts';
import { fromBase64Url, toBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import type { LibraryApi } from '../src/contexts/library/application/ports.ts';
import {
  applyInput,
  blankWarranty,
  firstMistake,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import { createLibrary, type Library, type LibraryAccount } from '../src/contexts/library/index.ts';
import { libraryApi, libraryError } from '../src/contexts/library/infrastructure/library-api.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  input,
  MemoryLibraryStore,
  names,
  newAccount,
  only,
} from './support/library.ts';

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const add = async (library: Library, part = {}) => {
  expect(await library.edit().save(input(part))).toMatchObject({ status: 'saved' });
  await library.sync({ fresh: true });
};

/** 呼ばれたことを知らせ、`release` まで答えを止める */
function gate() {
  const reached = Promise.withResolvers<undefined>();
  const opened = Promise.withResolvers<undefined>();
  return {
    reached: reached.promise,
    release: () => {
      opened.resolve(undefined);
    },
    async pass() {
      reached.resolve(undefined);
      await opened.promise;
    },
  };
}

/** API と端末の控えに、途中で手を入れられるタブ */
function tab(api: LibraryApi = server.api, store: MemoryLibraryStore = device.store) {
  return createLibrary({
    api,
    store,
    withRemembered: (work) => work(device.remembered),
    sessionLost: () => undefined,
    now: () => server.time,
  });
}

describe('途中で、閉じる・別の人が開く', () => {
  it('前の人の控えを開いている途中で別の人が開いても、前の人の製品は一度も出ない', async () => {
    await add(await device.open(hanako), { name: '花子の炊飯器' });
    const taro = await newAccount('taro');
    const held = gate();
    class SlowStore extends MemoryLibraryStore {
      override async load(accountId: string, vaultId: string) {
        const found = await device.store.load(accountId, vaultId);
        if (accountId === 'hanako') await held.pass();
        return found;
      }
    }
    server.offline = true;
    const library = tab(server.api, new SlowStore());
    const shown: string[] = [];
    library.subscribe(() => {
      shown.push(...names(library));
    });
    library.open(hanako);
    await held.reached;
    device.remembered = ['taro'];
    library.open(taro);
    const synced = library.sync();
    held.release();
    await synced;
    // 同じ控えを同じ手順で開き終わるまで待てば、前の人の分の処理も終わっている
    await new FakeDevice(server, ['hanako']).open(hanako);
    await device.open(hanako);
    expect(shown).toEqual([]);
    expect(names(library)).toEqual([]);
  });

  it.each(['close', 'switch'] as const)(
    '保存の応答を待つ間の %s: 後で届いても、控えにもメモリにも置かない',
    async (how) => {
      const held = gate();
      const api = server.api;
      const library = tab({
        ...api,
        put: async (vaultId, write) => {
          await api.put(vaultId, write);
          await held.pass();
        },
      });
      library.open(hanako);
      await library.sync();
      const saving = library.edit().save(input({ name: '花子の炊飯器' }));
      await held.reached;
      if (how === 'close') library.close();
      device.remembered = how === 'close' ? [] : ['taro'];
      if (how === 'close') await library.tidy();
      else library.open(await newAccount('taro'));
      server.products.clear();
      held.release();
      await saving;
      await library.sync();
      expect(names(library)).toEqual([]);
      expect(device.store.held()).toEqual([]);
      expect(device.store.accounts()).toEqual(how === 'close' ? [] : ['taro']);
    },
  );

  it('前の人の受け取りが終わっていなくても、次の人の受け取りは始まる', async () => {
    const held = gate();
    const taro = await newAccount('taro');
    const api = server.api;
    const listed: string[] = [];
    const library = tab({
      ...api,
      list: async (vaultId, after) => {
        listed.push(vaultId);
        if (vaultId === hanako.vaults[0]?.id) await held.pass();
        return api.list(vaultId, after);
      },
    });
    library.open(hanako);
    const first = library.sync();
    await held.reached;
    device.remembered = ['taro'];
    library.open(taro);
    await library.sync();
    held.release();
    await first;
    expect(listed).toEqual([hanako.vaults[0]?.id, taro.vaults[0]?.id]);
    expect(library.state()).toMatchObject({ complete: true, receiving: false });
  });

  it('控えに書いている途中で別の人が開いたら、前の人の製品を出さない', async () => {
    const held = gate();
    let holding = false;
    class SlowStore extends MemoryLibraryStore {
      override async update(...args: Parameters<MemoryLibraryStore['update']>) {
        await device.store.update(...args);
        if (holding) await held.pass();
      }
      override admit(accountId: string, vaultIds: readonly string[]) {
        return device.store.admit(accountId, vaultIds);
      }
    }
    const library = tab(server.api, new SlowStore());
    library.open(hanako);
    await library.sync();
    holding = true;
    const saving = library.edit().save(input({ name: '花子の炊飯器' }));
    await held.reached;
    const taro = await newAccount('taro');
    device.remembered = ['taro'];
    server.offline = true;
    library.open(taro);
    await library.sync();
    held.release();
    await saving;
    expect(names(library)).toEqual([]);
  });

  it('受け取っている途中で、ほかのタブが控えを消したら、書き戻さない', async () => {
    await add(await new FakeDevice(server, ['hanako']).open(hanako));
    const held = gate();
    const api = server.api;
    const library = tab({
      ...api,
      list: async (vaultId, after) => {
        const page = await api.list(vaultId, after);
        await held.pass();
        return page;
      },
    });
    library.open(hanako);
    const synced = library.sync();
    await held.reached;
    await device.store.retain([]);
    held.release();
    await synced;
    expect(device.store.vaults.size).toBe(0);
  });
});

describe('2 つのタブと、世代', () => {
  it('古い世代のタブが遅れて受け取ったページは、新しい世代の控えに混ぜない', async () => {
    const writer = await new FakeDevice(server, ['hanako']).open(hanako);
    await add(writer, { name: '残る製品' });
    const first = await device.open(hanako);
    const before = new Map(server.products);
    await add(writer, { name: '戻す前に足した製品' });

    const held = gate();
    const api = server.api;
    const slow = tab({
      ...api,
      list: async (vaultId, after) => {
        const page = await api.list(vaultId, after);
        await held.pass();
        return page;
      },
    });
    slow.open(hanako);
    const synced = slow.sync();
    await held.reached;
    server.rollBack(before);
    await first.sync();
    held.release();
    await synced;
    expect(device.store.held()).toHaveLength(1);
    server.offline = true;
    expect(names(await device.open(hanako))).toEqual(['残る製品']);
  });

  it('受け取り直している途中で、また世代が変わったら、控えを替えずに失敗にして、次で直る', async () => {
    const library = await device.open(hanako);
    await add(library, { name: '一つ目' });
    await add(library, { name: '二つ目' });
    server.rollBack(server.products);
    server.pageSize = 1;
    const api = server.api;
    let calls = 0;
    const other = tab({
      ...api,
      list: async (vaultId, after) => {
        calls += 1;
        // 1 回目で世代が違うと分かり、2 回目からはじめから受け取り直す。その続きの前に戻す
        if (calls === 3) server.rollBack(server.products);
        return api.list(vaultId, after);
      },
    });
    other.open(hanako);
    expect(await other.sync()).toBe('trouble');
    expect(names(other)).toEqual(['一つ目', '二つ目']);
    expect(device.store.held()).toHaveLength(2);
    expect(await other.sync()).toBeNull();
    expect(names(other)).toEqual(['一つ目', '二つ目']);
  });

  it('2 つのタブが別々に足しても、控えから落ちない', async () => {
    const first = await device.open(hanako);
    const second = await device.open(hanako);
    await Promise.all([
      first.edit().save(input({ name: '一つ目' })),
      second.edit().save(input({ name: '二つ目' })),
    ]);
    await Promise.all([first.sync({ fresh: true }), second.sync({ fresh: true })]);
    server.offline = true;
    expect(names(await device.open(hanako))).toEqual(['一つ目', '二つ目']);
  });
});

describe('応答が届かないまま、ほかの端末が変える', () => {
  it('届かなかった削除の後で、ほかの端末が戻して直していたら、消し直さずに知らせる', async () => {
    const first = await device.open(hanako);
    await add(first);
    const stale = only(first);
    server.lose('put');
    expect(await first.remove(stale)).toBe('unreachable');
    const second = await new FakeDevice(server, ['hanako']).open(hanako);
    await second.restore(only(second));
    await second.edit(only(second).id).save(input({ name: '直した炊飯器' }));

    // 送り直しは、同じ送信の ID なので「書けていた」になるが、直した中身は消さない
    expect(await first.remove(stale)).toBeNull();
    await first.sync({ fresh: true });
    expect(only(first).product).toMatchObject({ name: '直した炊飯器' });
    expect(only(first).product).not.toHaveProperty('deletedAt');
  });

  it('届かなかった完全な削除の後で、ほかの端末が先に終えていても、送り直せる', async () => {
    const first = await device.open(hanako);
    await add(first);
    await first.remove(only(first));
    const stale = only(first);
    server.fail('purge');
    expect(await first.purge(stale)).toBe('unreachable');
    const second = await new FakeDevice(server, ['hanako']).open(hanako);
    await second.purge(only(second));
    expect(await first.purge(stale)).toBeNull();
    expect(names(first)).toEqual([]);
  });

  it('429 と、1 日の回数の上限の後は、同じ送信の ID で続き、1 つだけ書く', async () => {
    const ids: string[] = [];
    const api = server.api;
    const library = tab({
      ...api,
      put: (vaultId, write) => {
        ids.push(write.writeId);
        return api.put(vaultId, write);
      },
    });
    library.open(hanako);
    await library.sync();
    const editor = library.edit();
    const entered = input();
    server.fail('put', 'too-many-requests');
    expect(await editor.save(entered)).toMatchObject({ problem: 'too-many-requests' });
    server.fail('put', 'daily-limit');
    expect(await editor.save(entered)).toMatchObject({ problem: 'daily-limit' });
    expect(await editor.save(entered)).toMatchObject({ status: 'saved' });
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
    expect(server.products.size).toBe(1);
  });

  it.each(['too-many-products', 'storage-full'] as const)(
    '%s で断られても消せて、その後に同じ画面から登録できる',
    async (code) => {
      const library = await device.open(hanako);
      await add(library, { name: '前からある製品' });
      const editor = library.edit();
      server.fail('put', code);
      expect(await editor.save(input())).toMatchObject({ problem: code });
      expect(await library.remove(only(library))).toBeNull();
      expect(await editor.save(input())).toMatchObject({ status: 'saved' });
      await library.sync({ fresh: true });
      expect(library.state().entries).toHaveLength(2);
    },
  );
});

describe('おかしなサーバー', () => {
  it('ほかの製品の記録と入れ替えても、どちらの中身も替えない', async () => {
    const library = await device.open(hanako);
    await add(library, { name: '一つ目' });
    await add(library, { name: '二つ目' });
    const [a, b] = [...server.products.values()];
    if (!a?.record || !b?.record) throw new Error('製品がない');
    server.place({ ...a, version: 2, record: b.record });
    server.place({ ...b, version: 2, record: a.record });
    await library.sync();
    expect(names(library)).toEqual(['一つ目', '二つ目']);
    expect(library.state().unread).toBe(2);
    expect(library.state().entries.map(({ version }) => version)).toEqual([1, 1]);
  });

  it('完全に消した印の後で、前の記録を返しても、戻さない', async () => {
    const library = await device.open(hanako);
    await add(library);
    const [old] = server.products.values();
    if (!old) throw new Error('製品がない');
    await library.remove(only(library));
    await library.purge(only(library));
    await library.sync({ fresh: true });
    for (const version of [old.version, 3, 4]) {
      server.place({ ...old, version });
      await library.sync();
      expect(names(library)).toEqual([]);
    }
    server.offline = true;
    expect(names(await device.open(hanako))).toEqual([]);
  });
});

describe('応答の形', () => {
  const api = () =>
    libraryApi(httpClient(libraryError), { encode: toBase64Url, decode: fromBase64Url });
  const respond = (status: number, body: string) => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(body, { status })));
  };
  const state = { id: crypto.randomUUID(), version: 1, change: 1, changedAt: 0 };

  it.each([
    ['画面の HTML', '<!doctype html>'],
    ['空', ''],
    ['世代がない', JSON.stringify({ products: [], more: false })],
    ['世代が 0', JSON.stringify({ generation: 0, products: [], more: false })],
    [
      '記録が base64url ではない',
      JSON.stringify({
        generation: 1,
        more: false,
        products: [{ ...state, keyVersion: 1, deletedAt: null, record: '<script>'.repeat(9) }],
      }),
    ],
    [
      '知らない項目',
      JSON.stringify({ generation: 1, more: false, products: [{ ...state, record: null, x: 1 }] }),
    ],
  ])('一覧が %s なら、使わない', async (_name, body) => {
    respond(200, body);
    await expect(api().list('v', 0)).rejects.toMatchObject({ code: 'trouble' });
  });

  it.each([
    ['ほかの版', JSON.stringify({ version: 9 })],
    ['空の JSON', '{}'],
    ['空', ''],
  ])('保存の返事が %s なら、書けたことにしない', async (_name, body) => {
    respond(200, body);
    const write = {
      ...{ productId: state.id, generation: 1, writeId: crypto.randomUUID() },
      ...{ baseVersion: 0, keyVersion: 1, record: new Uint8Array(40), deleted: false },
    };
    await expect(api().put('v', write)).rejects.toMatchObject({ code: 'trouble' });
  });

  it.each([
    [409, 'record_storage_full', 'storage-full'],
    [409, 'product_limit_reached', 'too-many-products'],
    [429, 'too_many_requests', 'too-many-requests'],
    [409, 'generation_changed', 'generation-changed'],
    [500, 'なにか', 'trouble'],
  ])('%i %s は %s にする', async (status, error, code) => {
    respond(status, JSON.stringify({ error }));
    await expect(api().list('v', 0)).rejects.toMatchObject({ code });
  });
});

describe('入力の境目', () => {
  it.each([
    ['100 文字', 'あ'.repeat(100), true],
    ['前後の空白を除いて 100 文字', `  ${'あ'.repeat(100)}  `, true],
    ['101 文字', 'あ'.repeat(101), false],
    ['絵文字 50 個', '🍚'.repeat(50), true],
    ['絵文字 51 個', '🍚'.repeat(51), false],
    ['片方だけのサロゲート', '炊飯器\ud83c', false],
    ['全角の空白だけ', '\u3000\u3000', false],
  ])('名前が %s', (_name, name, accepted) => {
    expect(applyInput(null, input({ name }), 1) !== null).toBe(accepted);
  });

  it('制御文字や向きを変える文字は、そのまま持ち、作り変えない', () => {
    const name = '炊\u0000飯\u202e器\n';
    expect(applyInput(null, input({ name }), 1)?.name).toBe('炊\u0000飯\u202e器');
  });

  it.each([
    ['2028-02-29', true],
    ['2026-02-29', false],
    ['2100-02-29', false],
    ['2000-02-29', true],
    ['1899-12-31', false],
    ['10000-01-01', false],
    ['2026-3-14', false],
    ['2026-03-14T00:00', false],
  ])('購入日 %s', (purchasedOn, accepted) => {
    expect(firstMistake(input({ purchasedOn })) === null).toBe(accepted);
    expect(applyInput(null, input({ purchasedOn }), 1) !== null).toBe(accepted);
  });

  it('知らない長さの保証は、入力を通しても変えない', () => {
    const start = applyInput(
      null,
      input({ warranties: [{ ...blankWarranty('maker'), term: 7 }] }),
      1,
    );
    expect(applyInput(start, toInput(start), 1)).toEqual(start);
  });
});
