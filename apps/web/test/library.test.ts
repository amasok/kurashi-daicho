import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  names,
  newAccount,
  only,
  sealJson,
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
  await flush(library);
};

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
    await flush(second);
    await first.sync();
    expect(names(first)).toEqual(['炊飯器']);

    expect(await first.remove(only(first))).toBeNull();
    await flush(first);
    await second.sync();
    expect(only(second).product.deletedAt).toBeDefined();
    expect(await second.restore(only(second))).toBeNull();
    await flush(second);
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
    await flush(first);
    const stale = await new FakeDevice(server, ['hanako']).open(hanako);
    const shown = only(stale);
    await first.restore(only(first));
    await first.edit(only(first).id).save(input({ name: '直した炊飯器' }));
    await first.remove(only(first));
    await flush(first);

    expect(await stale.purge(shown)).toBe('changed');
    expect(names(stale)).toEqual(['直した炊飯器']);
    expect([...server.products.values()][0]?.record).not.toBeNull();
  });

  it('続きがなくなるまで受け取り、途中で切れたら、その続きから始める', async () => {
    const first = await device.open(hanako);
    for (let count = 1; count <= 5; count++) await add(first, { name: `製品${String(count)}` });
    server.pageSize = 2;
    server.lists.length = 0;
    const second = new FakeDevice(server, ['hanako']).tab();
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

    // まだ送っていない分も、暗号文のまま置く
    await again.edit(only(again).id).save(input({ name: '直した炊飯器', model: 'HZ-100' }));
    expect(device.store.pending()).toHaveLength(1);
    const placed = [...device.store.held(), ...device.store.pending(), ...server.sent].map(
      (value) =>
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
    expect(device.store.pending()).toEqual([]);
    expect(library.state().kept).toBe(false);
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
    expect(library.state()).toMatchObject({ storageFailed: true, kept: false });
    expect(names(library)).toHaveLength(1);
  });

  it.each(['admit', 'update'] as const)(
    '1 度だけ置けなくても伝え、開き直すと直る: %s',
    async (name) => {
      const writer = await new FakeDevice(server, ['hanako']).open(hanako);
      await add(writer, { name: '1 つ目' });
      vi.spyOn(device.store, name).mockRejectedValueOnce(new Error('quota'));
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

  it('控えが壊れている間に世代が変わったら、読めるものだけを選んでもらう', async () => {
    const library = await device.open(hanako);
    await add(library, { name: '1 つ目' });
    await add(library, { name: '2 つ目' });
    for (const { products } of device.store.vaults.values()) {
      const [first] = products.values();
      first?.copy?.state.record?.fill(1, 20);
    }
    server.rollBack(new Map());
    const again = await device.open(hanako);
    expect(only(again)).toMatchObject({ product: { name: '2 つ目' }, waiting: { step: 'gone' } });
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
    await flush(library);
    for (const state of [
      old,
      { ...old, version: 2, record: await sealJson(hanako, old.id, 2, '{}') },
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
    server.place({ ...shape, record: await sealJson(hanako, id, 2, json) });
    await library.sync();
    expect(library.state().unread).toBe(1);
    expect(only(library)).toMatchObject({ product, locked: 'unread' });
    expect(await library.remove(only(library))).toBe('locked');
    const again = await device.open(hanako);
    expect(again.state().unread).toBe(1);

    // 次に読める版が来たら、元に戻る
    const next = JSON.stringify({ ...product, name: '直った炊飯器' });
    server.place({ ...shape, version: 3, record: await sealJson(hanako, id, 3, next) });
    await library.sync();
    expect(library.state().unread).toBe(0);
    expect(only(library)).toMatchObject({ locked: null, version: 3 });
  });

  it('新しい画面が書いた製品は、見るだけにする', async () => {
    const library = await device.open(hanako);
    await add(library);
    const { id, product } = only(library);
    const record = await sealJson(hanako, id, 2, JSON.stringify({ ...product, format: 2 }));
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
  it('見ていない中身は、版の番号が同じでも、完全に消せない', async () => {
    const library = await device.open(hanako);
    await add(library);
    await library.remove(only(library));
    await flush(library);
    const shown = only(library);
    const [state] = server.products.values();
    if (!state) throw new Error('製品がない');
    const swap = async (json: object) => {
      const record = await sealJson(hanako, state.id, 2, JSON.stringify(json));
      server.rollBack(new Map([[state.id, { ...state, record } as never]]));
      await library.sync();
    };

    await swap({ format: 2, title: '読めない' });
    expect(await library.purge(only(library))).toBe('locked');
    await swap({ ...shown.product, name: '別の中身' });
    expect(only(library)).toMatchObject({ product: shown.product, waiting: { step: 'choose' } });
    expect(await library.purge(shown)).toBe('changed');
    expect([...server.products.values()]).toMatchObject([{ version: 2 }]);
  });

  it('受け取り直す間に、ほかのタブがもっと新しい世代に替えたら、古いほうで戻さない', async () => {
    const library = await device.open(hanako);
    await add(library, { name: '前' });
    const other = await device.open(hanako);
    server.rollBack(new Map(server.products));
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
    await library.sync();
    await device.idle();
    expect(only(library)).toMatchObject({ product: { name: '前' }, waiting: { step: 'gone' } });
    expect(only(other).waiting?.step).toBe('gone');
  });

  it('中身が同じなら、何も聞かず、そのまま続きを書く', async () => {
    const library = await device.open(hanako);
    await add(library);
    server.rollBack(server.products);
    await library.sync();
    expect(only(library).waiting).toBeNull();
    await library.edit(only(library).id).save(input({ name: '新しい名前' }));
    await flush(library);
    expect(only(library)).toMatchObject({ version: 2, waiting: null });
    server.rollBack(server.products);
    await add(library, { name: '2 つ目' });
    expect(names(library)).toEqual(['2 つ目', '新しい名前']);
    expect(library.state().unsent).toBe(0);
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

  it('まだ送っていない消す印があれば、先に送ってから、完全に消す', async () => {
    const library = await device.open(hanako);
    await add(library);
    server.fail('put');
    await library.remove(only(library));
    await device.idle();
    expect(only(library).waiting).toMatchObject({ step: 'send' });
    expect(await library.purge(only(library))).toBeNull();
    expect(names(library)).toEqual([]);
  });

  it('完全に消した応答が届かなければ、もう一度押して確かめる', async () => {
    const library = await device.open(hanako);
    await add(library);
    await library.remove(only(library));
    await flush(library);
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
