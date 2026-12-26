import { encryptRecord, recordKeyFromVaultKey } from '@torisetsu/crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  input,
  names,
  newAccount,
  only,
  text,
} from './support/library.ts';

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
});

const add = async (library: Library, part = {}) => {
  expect(await library.edit().save(input(part))).toMatchObject({ status: 'saved' });
  await library.sync({ fresh: true });
};

/** 決まりに合わない記録も、正しい鍵で暗号化する */
async function seal(account: LibraryAccount, id: string, version: number, json: string) {
  const [vault] = account.vaults;
  if (!vault) throw new Error('保管庫がない');
  const context = { vault: vault.id, keyVersion: 1, type: 'product', id, version };
  const key = await recordKeyFromVaultKey(vault.key);
  return encryptRecord(key, context, new TextEncoder().encode(json));
}

describe('2 台での受け渡し', () => {
  it('登録・編集・削除・戻す・完全な削除が伝わる', async () => {
    const first = await device.open(hanako);
    const second = await new FakeDevice(server, ['hanako']).open(hanako);
    await add(first);
    await second.sync();
    expect(names(second)).toEqual(['ほしぞら炊飯器']);

    expect(await second.edit(only(second).id).save(input({ name: '炊飯器' }))).toMatchObject({
      status: 'saved',
    });
    await first.sync();
    expect(names(first)).toEqual(['炊飯器']);

    expect(await first.remove(only(first))).toBeNull();
    await second.sync();
    expect(only(second).product.deletedAt).toBeDefined();
    expect(await second.restore(only(second))).toBeNull();
    await first.sync();
    expect(only(first).product).not.toHaveProperty('deletedAt');

    await first.remove(only(first));
    expect(await first.purge(only(first))).toBeNull();
    await second.sync();
    expect(names(second)).toEqual([]);
    expect(device.store.held()).toMatchObject([{ copy: { state: { record: null } } }]);
  });

  it('戻して直された製品を、古い画面から完全に消せない', async () => {
    const first = await device.open(hanako);
    await add(first);
    await first.remove(only(first));
    const stale = await new FakeDevice(server, ['hanako']).open(hanako);
    const shown = only(stale);
    await first.restore(only(first));
    await first.edit(only(first).id).save(input({ name: '直した炊飯器' }));
    await first.remove(only(first));

    expect(await stale.purge(shown)).toBe('changed');
    expect(names(stale)).toEqual(['直した炊飯器']);
    expect([...server.products.values()][0]?.record).not.toBeNull();
  });

  it('続きがなくなるまで受け取り、途中で切れたら、その続きから始める', async () => {
    const first = await device.open(hanako);
    for (let count = 1; count <= 5; count++) await add(first, { name: `製品${String(count)}` });
    server.pageSize = 2;
    server.lists.length = 0;
    const other = new FakeDevice(server, ['hanako']);
    const second = other.tab();
    second.open(hanako);
    let pages = 0;
    second.subscribe(() => {
      const found = second.state().entries.length / 2;
      if (found > pages) {
        pages = found;
        if (pages === 1) server.fail('list');
      }
    });
    expect(await second.sync()).toBe('unreachable');
    expect(second.state().complete).toBe(false);
    expect(await second.sync()).toBeNull();
    expect(second.state()).toMatchObject({ complete: true, problem: null });
    expect(names(second)).toHaveLength(5);
    expect(server.lists).toEqual([0, 2, 4]);
  });
});

describe('控え', () => {
  it('つながらなくても見られ、端末に置いたものから中身は読めない', async () => {
    const first = await device.open(hanako);
    await add(first, { model: 'HZ-100' });
    server.offline = true;
    const again = await device.open(hanako);
    expect(again.state()).toMatchObject({ complete: true, problem: 'unreachable' });
    expect(names(again)).toEqual(['ほしぞら炊飯器']);

    const placed = [...device.store.held(), ...server.sent].map((value) =>
      JSON.stringify(value, (_name, item: unknown) =>
        item instanceof Uint8Array ? text(item as Uint8Array<ArrayBuffer>) : item,
      ),
    );
    expect(placed.join()).not.toMatch(/炊飯器|HZ-100/);
  });

  it('覚えない人の分は置かない', async () => {
    device.remembered = [];
    const library = await device.open({ ...hanako, remembered: false });
    await add(library);
    expect(names(library)).toHaveLength(1);
    expect(device.store.vaults.size).toBe(0);
  });

  it('ログアウトか、端末を外したら消す。使わないときに閉じた分は残し、同じ鍵で読める', async () => {
    const library = await device.open(hanako);
    await add(library);
    library.close();
    expect(library.state()).toMatchObject({ status: 'closed', entries: [] });
    device.remembered = null;
    await library.tidy();
    expect(device.store.held()).toHaveLength(1);

    server.offline = true;
    device.remembered = ['hanako'];
    expect(names(await device.open(hanako))).toHaveLength(1);
    device.remembered = [];
    await library.tidy();
    expect(device.store.vaults.size).toBe(0);
  });

  it('違うアカウントで開くと、前の人の分を消す', async () => {
    await add(await device.open(hanako));
    device.remembered = ['taro'];
    server.products.clear();
    const library = await device.open(await newAccount('taro'));
    expect(names(library)).toEqual([]);
    expect(device.store.accounts()).toEqual(['taro']);
  });

  it('待つ間に閉じたら、届いたものを、メモリにも端末にも置かない', async () => {
    const writer = await new FakeDevice(server, ['hanako']).open(hanako);
    await add(writer);
    const library = device.tab();
    library.open(hanako);
    const received = library.sync();
    library.close();
    device.remembered = [];
    await library.tidy();
    await received;
    expect(library.state().entries).toEqual([]);
    expect(device.store.held()).toEqual([]);
  });

  it('端末に置けなくても、メモリで使え、そのことを伝える', async () => {
    device.store.broken = true;
    const library = await device.open(hanako);
    await add(library);
    expect(library.state().storageFailed).toBe(true);
    expect(names(library)).toHaveLength(1);
  });

  it.each(['admit', 'update'] as const)(
    '1 度だけ置けなくても伝え、開き直すと直る: %s',
    async (name) => {
      const writer = await new FakeDevice(server, ['hanako']).open(hanako);
      await add(writer, { name: '1 つ目' });
      const { store } = device;
      const work = store[name].bind(store);
      store[name] = () => {
        store[name] = work as never;
        return Promise.reject(new Error('quota'));
      };
      const library = await device.open(hanako);
      await add(writer, { name: '2 つ目' });
      await library.sync();
      expect(library.state().storageFailed).toBe(true);
      expect(names(library)).toEqual(['1 つ目', '2 つ目']);
      await device.open(hanako);
      server.offline = true;
      expect(names(await device.open(hanako))).toEqual(['1 つ目', '2 つ目']);
    },
  );

  it('壊れた控えを捨てた後に、ほかのタブが続きを書いても、抜けたままにならない', async () => {
    const library = await device.open(hanako);
    await add(library, { name: '1 つ目' });
    for (const { products } of device.store.vaults.values()) {
      for (const { copy } of products.values()) copy?.state.record?.fill(1, 20);
    }
    server.offline = true;
    await device.open(hanako);
    server.offline = false;
    await add(library, { name: '2 つ目' });
    expect(names(await device.open(hanako))).toEqual(['1 つ目', '2 つ目']);
  });

  it('控えが壊れている間に世代が変わっても、サーバーにないものを残さない', async () => {
    const library = await device.open(hanako);
    await add(library, { name: '1 つ目' });
    await add(library, { name: '2 つ目' });
    for (const { products } of device.store.vaults.values()) {
      const [first] = products.values();
      first?.copy?.state.record?.fill(1, 20);
    }
    server.rollBack(new Map());
    expect(names(await device.open(hanako))).toEqual([]);
    expect(device.store.held()).toEqual([]);
  });

  it('控えが壊れていたら、はじめから受け取り直す', async () => {
    await add(await device.open(hanako));
    for (const { products } of device.store.vaults.values()) {
      for (const { copy } of products.values()) copy?.state.record?.fill(1, 20);
    }
    server.lists.length = 0;
    expect(names(await device.open(hanako))).toHaveLength(1);
    expect(server.lists).toEqual([0]);
    // 端末のほうも直っている
    server.offline = true;
    expect(names(await device.open(hanako))).toHaveLength(1);
  });
});

describe('おかしな記録', () => {
  it('見たことのある版より古いものと、同じ版で中身が違うものを断る', async () => {
    const library = await device.open(hanako);
    await add(library);
    const [old] = server.products.values();
    if (!old) throw new Error('製品がない');
    await library.edit(old.id).save(input({ name: '新しい名前' }));
    await library.sync({ fresh: true });
    for (const state of [
      old,
      { ...old, version: 2, record: await seal(hanako, old.id, 2, '{}') },
      { id: old.id, version: 1, changedAt: 0, record: null },
    ]) {
      server.place(state);
      await library.sync();
      expect(names(library)).toEqual(['新しい名前']);
      expect(only(library).locked).toBe('unread');
    }
    // 控えのほうも、替わっていない
    server.offline = true;
    expect(names(await device.open(hanako))).toEqual(['新しい名前']);
  });

  it.each([
    ['形が合わない', JSON.stringify({ format: 1, name: '' })],
    ['JSON ではない', 'こわれた'],
    ['新しすぎて読めない', JSON.stringify({ format: 2, title: '炊飯器' })],
  ])('開けない変更は、前の控えを残して伝える: %s', async (_name, json) => {
    const library = await device.open(hanako);
    await add(library);
    const { id, product } = only(library);
    const shape = { id, version: 2, changedAt: 0, keyVersion: 1, deletedAt: null };
    server.place({ ...shape, record: await seal(hanako, id, 2, json) });
    await library.sync();
    expect(library.state().unread).toBe(1);
    expect(only(library)).toMatchObject({ product, locked: 'unread' });
    expect(await library.remove(only(library))).toBe('locked');
    const again = await device.open(hanako);
    expect(again.state().unread).toBe(1);

    // 次に読める版が来たら、元に戻る
    const next = JSON.stringify({ ...product, name: '直った炊飯器' });
    server.place({ ...shape, version: 3, record: await seal(hanako, id, 3, next) });
    await library.sync();
    expect(library.state().unread).toBe(0);
    expect(only(library)).toMatchObject({ locked: null, version: 3 });
  });

  it('新しい画面が書いた製品は、見るだけにする', async () => {
    const library = await device.open(hanako);
    await add(library);
    const { id, product } = only(library);
    const record = await seal(hanako, id, 2, JSON.stringify({ ...product, format: 2 }));
    server.place({ id, version: 2, changedAt: 0, keyVersion: 1, deletedAt: null, record } as never);
    await library.sync();
    expect(only(library)).toMatchObject({ locked: 'newer', version: 2 });
    expect(library.state().unread).toBe(0);
    expect(await library.remove(only(library))).toBe('locked');
  });

  it('同じ製品が 2 つある応答を断る', async () => {
    const library = await device.open(hanako);
    await add(library);
    const [state] = server.products.values();
    if (!state) throw new Error('製品がない');
    const twice = [6, 7].map((change): [string, never] => [
      String(change),
      { ...state, change } as never,
    ]);
    server.products = new Map(twice);
    expect(await library.sync()).toBe('trouble');
  });

  it('番号が進まない応答を、いつまでも受け取り続けない', async () => {
    const library = device.tab();
    library.open(hanako);
    server.pageSize = 0;
    server.place({ id: crypto.randomUUID(), version: 1, changedAt: 0, record: null });
    expect(await library.sync()).toBe('trouble');
  });
});

describe('世代', () => {
  it('見ていない中身は、版の番号が同じでも、完全に消せず、上書きもしない', async () => {
    const library = await device.open(hanako);
    await add(library);
    const editor = library.edit(only(library).id);
    await library.remove(only(library));
    await library.sync({ fresh: true });
    const shown = only(library);
    const [state] = server.products.values();
    if (!state) throw new Error('製品がない');
    const swap = async (json: object) => {
      const record = await seal(hanako, state.id, 2, JSON.stringify(json));
      server.rollBack(new Map([[state.id, { ...state, record } as never]]));
      await library.sync();
    };

    await swap({ format: 2, title: '読めない' });
    expect(await library.purge(only(library))).toBe('locked');
    await swap({ ...shown.product, name: '別の中身' });
    expect(await library.purge(shown)).toBe('changed');
    expect(await library.restore(shown)).toBe('changed');
    expect(await editor.save(input({ name: '古い画面の入力' }))).toMatchObject({
      status: 'changed',
      latest: { name: '別の中身' },
    });
    expect([...server.products.values()]).toMatchObject([{ version: 2 }]);
  });

  it('受け取り直す間に、ほかのタブがもっと新しい世代に替えたら、古いほうで戻さない', async () => {
    const library = await device.open(hanako);
    await add(library, { name: '前' });
    const other = await device.open(hanako);
    const before = new Map(server.products);
    server.rollBack(before);
    const update = device.store.update.bind(device.store);
    let raced = false;
    device.store.update = async (...args) => {
      if (!raced) {
        raced = true;
        server.rollBack(new Map());
        await other.sync();
      }
      return update(...args);
    };
    await library.sync();
    expect(device.store.held()).toEqual([]);
    await library.sync();
    expect(names(library)).toEqual([]);
  });

  it('変わったら、はじめから受け取り直し、サーバーにないものは控えからも消す', async () => {
    const library = await device.open(hanako);
    await add(library, { name: '残る製品' });
    const before = new Map(server.products);
    await library.edit(only(library).id).save(input({ name: '戻す前に直した名前' }));
    await add(library, { name: '戻す前に足した製品' });
    server.rollBack(before);
    await library.sync();
    expect(names(library)).toEqual(['残る製品']);
    expect(only(library).version).toBe(1);
    server.offline = true;
    expect(names(await device.open(hanako))).toEqual(['残る製品']);
  });

  it('書くときに分かったら、受け取り直してから伝える。中身が同じなら、そのまま書く', async () => {
    const library = await device.open(hanako);
    await add(library);
    server.rollBack(server.products);
    const saved = await library.edit(only(library).id).save(input({ name: '新しい名前' }));
    expect(saved).toMatchObject({ status: 'saved' });
    expect(names(library)).toEqual(['新しい名前']);
    server.rollBack(server.products);
    await add(library, { name: '2 つ目' });
    expect(names(library)).toEqual(['2 つ目', '新しい名前']);
  });
});

describe('保存', () => {
  it('待つ間にアカウントが替わったら、次の人の保管庫に書かない', async () => {
    const library = await device.open(hanako);
    const editor = library.edit();
    const entry = input();
    server.lose('put');
    await editor.save(entry);
    server.products.clear();
    const taro = await newAccount('taro');
    server.fail('put', 'storage-full');
    const saving = editor.save(entry);
    device.remembered = ['taro'];
    library.open(taro);
    expect(await saving).toMatchObject({ status: 'failed' });
    await library.sync();
    expect(await editor.save(entry)).toEqual({ status: 'failed', problem: 'trouble' });
    expect(names(library)).toEqual([]);
    expect(server.products.size).toBe(0);
  });

  it('続けて保存する間に、前の一覧が遅れて届いても、読めない変更にしない', async () => {
    const library = await device.open(hanako);
    const { id } = (await library.edit().save(input())) as { id: string };
    const old = [...server.products.values()];
    await library.edit(id).save(input({ name: '次の名前' }));
    const latest = server.products;
    server.products = new Map(old.map((state) => [state.id, state]));
    await library.sync({ fresh: true });
    expect(only(library)).toMatchObject({ locked: null, product: { name: '次の名前' } });
    server.products = latest;
    await library.sync();
    expect(only(library)).toMatchObject({ locked: null, version: 2 });
  });

  it('応答が届かなければ、同じ送信の ID で送り直し、2 つにしない', async () => {
    const library = await device.open(hanako);
    const editor = library.edit();
    const entered = input();
    server.lose('put');
    expect(await editor.save(entered)).toEqual({ status: 'failed', problem: 'unreachable' });
    expect(await editor.save(entered)).toMatchObject({ status: 'saved' });
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(only(library).version).toBe(1);
  });

  it('届かなかった後に入力を直したら、前の結果を確かめてから、次の版にする', async () => {
    const library = await device.open(hanako);
    const editor = library.edit();
    const entered = input();
    server.lose('put');
    await editor.save(entered);
    const changed = { ...entered, name: '直した名前' };
    expect(await editor.save(changed)).toMatchObject({ status: 'saved' });
    expect(only(library)).toMatchObject({ version: 2, product: { name: '直した名前' } });
    expect(new Set(server.sent.map(({ writeId }) => writeId)).size).toBe(2);
  });

  it('上限で断られた後に直した入力は、新しく送る', async () => {
    const library = await device.open(hanako);
    const editor = library.edit();
    server.fail('put', 'storage-full');
    expect(await editor.save(input())).toMatchObject({ problem: 'storage-full' });
    expect(await editor.save(input({ name: '短い' }))).toMatchObject({ status: 'saved' });
    expect(only(library).version).toBe(1);
  });

  it('書いている間に版が進んでいたら書かず、新しい内容を見てから、それに重ねる', async () => {
    const first = await device.open(hanako);
    await add(first);
    const second = await new FakeDevice(server, ['hanako']).open(hanako);
    const editor = first.edit(only(first).id);
    const theirs = JSON.stringify({ ...only(second).product, maker: '北星家電', color: '白' });
    const { id } = only(second);
    server.place({
      ...{ id, version: 2, changedAt: 0, keyVersion: 1, deletedAt: null },
      record: await seal(hanako, id, 2, theirs),
    });

    const entered = input({ name: 'わたしの名前' });
    const result = await editor.save(entered);
    expect(result).toMatchObject({ status: 'changed', latest: { maker: '北星家電' } });
    expect(names(first)).toEqual(['ほしぞら炊飯器']);
    expect(await editor.save(entered)).toMatchObject({ status: 'saved' });
    // 画面にない項目は残す
    expect(only(first)).toMatchObject({
      version: 3,
      product: { name: 'わたしの名前', color: '白' },
    });
  });

  it('ほかの端末で完全に消されていたら、次は新しい製品として登録する', async () => {
    const first = await device.open(hanako);
    await add(first);
    const second = await new FakeDevice(server, ['hanako']).open(hanako);
    const before = only(first).id;
    const editor = first.edit(before);
    await second.remove(only(second));
    await second.purge(only(second));
    expect(await editor.save(input())).toEqual({ status: 'changed', latest: null });
    expect(await editor.save(input())).toMatchObject({ status: 'saved' });
    expect(only(first).id).not.toBe(before);
  });

  it('大きすぎる記録は送らない', async () => {
    const library = await device.open(hanako);
    await add(library);
    const { id, product } = only(library);
    const big = JSON.stringify({ ...product, note: 'あ'.repeat(10_600) });
    const record = await seal(hanako, id, 2, big);
    server.place({ id, version: 2, changedAt: 0, keyVersion: 1, deletedAt: null, record } as never);
    await library.sync();
    const sent = server.sent.length;
    expect(await library.edit(id).save(input())).toMatchObject({ problem: 'too-large' });
    expect(server.sent).toHaveLength(sent);
    // それでも、消すことはできる
    expect(await library.remove(only(library))).toBeNull();
  });

  it('ログインが切れていたら、確かめ直すように伝える', async () => {
    const library = await device.open(hanako);
    server.fail('put', 'unauthenticated');
    expect(await library.edit().save(input())).toMatchObject({ problem: 'unauthenticated' });
    expect(device.lostSessions).toHaveLength(1);
  });
});

describe('消す', () => {
  it('いまの記録に、消す印だけを付ける', async () => {
    const library = await device.open(hanako);
    await add(library);
    const { product } = only(library);
    server.time += 1000;
    await library.remove(only(library));
    expect(only(library).product).toEqual({ ...product, deletedAt: server.time });
    await library.restore(only(library));
    expect(only(library).product).toEqual(product);
  });

  it('応答が届かなければ、同じものを送り直す', async () => {
    const library = await device.open(hanako);
    await add(library);
    const entry = only(library);
    server.lose('put');
    expect(await library.remove(entry)).toBe('unreachable');
    expect(await library.remove(entry)).toBeNull();
    expect(server.sent.at(-1)).toEqual(server.sent.at(-2));
    server.lose('purge');
    expect(await library.purge(only(library))).toBe('unreachable');
    expect(await library.purge(only(library))).toBeNull();
    expect(names(library)).toEqual([]);
  });
});

it('製品の機能が切なら、そのことを伝える。つながらない間も変えない', async () => {
  const library = device.tab();
  library.open(hanako);
  server.fail('list', 'closed');
  await library.sync();
  expect(library.state().status).toBe('unavailable');
  server.fail('list');
  await library.sync();
  expect(library.state().status).toBe('unavailable');
  await library.sync();
  expect(library.state().status).toBe('open');
});
