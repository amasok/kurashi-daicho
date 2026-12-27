// 送信待ちを壊しにいく: 応答の消失・世代・完全な削除・「次」の組み合わせと、おかしなサーバー。製品は架空のもの
import { describe, expect, it } from 'vitest';
import {
  type LibraryApi,
  LibraryError,
  type LibraryStore,
} from '../src/contexts/library/application/ports.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  names,
  newAccount,
  only,
} from './support/library.ts';

/** 1 つの製品を登録して送り終えた端末と、同じ人の 2 台目 */
async function pair() {
  const server = new FakeLibraryServer();
  const account = await newAccount('hanako');
  const here = new FakeDevice(server, [account.accountId]);
  const there = new FakeDevice(server, [account.accountId]);
  const mine = await here.open(account);
  await mine.edit().save(input());
  await here.idle();
  await mine.sync({ fresh: true });
  const other = await there.open(account);
  return { server, account, here, there, mine, other, id: only(mine).id };
}

async function save(device: FakeDevice, library: Library, id: string, part: object) {
  const entry = library.state().entries.find((found) => found.id === id);
  if (!entry) throw new Error('製品がない');
  const { name, maker = '', model = '' } = entry.product;
  const result = await library.edit(id).save(input({ name, maker, model, ...part }));
  await device.idle();
  return result;
}

const reopen = async (device: FakeDevice, library: Library, account: LibraryAccount) => {
  library.close();
  return device.open(account);
};

/** 型番だけを送り、応答を失ってから、メーカーを「次」に置く */
async function lostThenNext() {
  const set = await pair();
  const { server, here, mine, id } = set;
  server.lose('put');
  await save(here, mine, id, { model: 'RC-55K' });
  server.offline = true;
  await save(here, mine, id, { maker: 'ミナト電機' });
  server.offline = false;
  return set;
}

describe('応答を失い、「次」があるとき', () => {
  it('ほかの端末がさらに直していても、3 つとも残り、書くのは 2 回だけ', async () => {
    const { server, here, there, mine, other, id, account } = await lostThenNext();
    await other.sync({ fresh: true });
    await save(there, other, id, { name: 'ほしぞら土鍋炊飯器' });
    await other.sync({ fresh: true });
    const before = server.writes.size;
    const again = await reopen(here, mine, account);
    await flush(again);
    expect(only(again).product).toMatchObject({
      name: 'ほしぞら土鍋炊飯器',
      model: 'RC-55K',
      maker: 'ミナト電機',
    });
    expect(again.state().unsent).toBe(0);
    expect(server.writes.size).toBe(before + 1);
  });

  it('世代が変わったら、「次」の内容を残して選んでもらう', async () => {
    const { server, here, mine, account } = await pair().then(async (set) => {
      const restored = new Map(set.server.products);
      set.server.lose('put');
      await save(set.here, set.mine, set.id, { model: 'RC-55K' });
      set.server.offline = true;
      await save(set.here, set.mine, set.id, { maker: 'ミナト電機' });
      set.server.rollBack(restored);
      set.server.offline = false;
      return set;
    });
    const again = await reopen(here, mine, account);
    await flush(again);
    expect(only(again).product).toMatchObject({ model: 'RC-55K', maker: 'ミナト電機' });
    expect(only(again).waiting).toMatchObject({ step: 'choose', origin: 'server' });
    expect(here.store.pending()).toHaveLength(1);
    expect(server.writes.size).toBe(0);
  });

  it('その間に完全に消されたら、「次」を残して、新しい製品として登録できる', async () => {
    const { server, here, mine, id, account } = await lostThenNext();
    server.place({ id, version: 4, changedAt: server.time, record: null });
    const again = await reopen(here, mine, account);
    await flush(again);
    const { waiting } = only(again);
    expect(waiting?.step).toBe('gone');
    expect(only(again).product).toMatchObject({ model: 'RC-55K', maker: 'ミナト電機' });
    await again.registerAgain(id, waiting?.seen ?? '');
    await flush(again);
    expect(only(again).id).not.toBe(id);
    expect(only(again).product).toMatchObject({ model: 'RC-55K', maker: 'ミナト電機' });
    expect(again.state().unsent).toBe(0);
  });
});

describe('消す印の応答を失ったとき', () => {
  it('ほかの端末が戻して直していたら、送り直しで消し直さない', async () => {
    const { server, here, there, mine, other, account } = await pair();
    server.lose('put');
    await mine.remove(only(mine));
    await here.idle();
    await other.sync({ fresh: true });
    await other.restore(only(other));
    await there.idle();
    await other.sync({ fresh: true });
    const before = server.writes.size;
    const again = await reopen(here, mine, account);
    await flush(again);
    expect(server.writes.size).toBe(before);
    expect(only(again).deletedAt).toBeNull();
    expect(again.state().unsent).toBe(0);
  });
});

describe('おかしなサーバー', () => {
  it('世代を変えずに版が巻き戻っても、送信待ちを残す', async () => {
    const { server, here, mine, id } = await pair();
    const old = server.products.get(id);
    await save(here, mine, id, { model: 'RC-55K' });
    await mine.sync({ fresh: true });
    server.offline = true;
    await save(here, mine, id, { maker: 'ミナト電機' });
    server.offline = false;
    if (!old) throw new Error('ない');
    server.place(old);
    await flush(mine);
    await here.retry();
    expect(only(mine).product).toMatchObject({ model: 'RC-55K', maker: 'ミナト電機' });
    expect(here.store.pending()).toHaveLength(1);
  });

  it('控えのない端末に、元より古い版が返ってきたら、まとめずに待つ', async () => {
    const { server, here, mine, id, account } = await pair();
    const old = server.products.get(id);
    await save(here, mine, id, { model: 'RC-55K' });
    await mine.sync({ fresh: true });
    server.offline = true;
    await save(here, mine, id, { maker: 'ミナト電機' });
    mine.close();
    await here.store.retain([]);
    server.offline = false;
    if (!old) throw new Error('ない');
    server.place(old);
    const before = server.writes.size;
    const again = await here.open(account);
    await flush(again);
    expect(server.writes.size).toBe(before);
    expect(only(again).product).toMatchObject({ model: 'RC-55K', maker: 'ミナト電機' });
    expect(here.store.pending()).toHaveLength(1);
  });

  it('送り直して初めて世代の変化を知っても、書けたかもしれない新しい製品は、黙って登録しない', async () => {
    const server = new FakeLibraryServer();
    const account = await newAccount('hanako');
    const here = new FakeDevice(server, [account.accountId]);
    const mine = await here.open(account);
    server.lose('put');
    await mine.edit().save(input());
    await here.idle();
    // 受け取り直さずに、送り直しの時間が来る
    server.rollBack(new Map());
    await here.retry();
    expect(server.products.size).toBe(0);
    expect(only(mine).waiting?.step).toBe('gone');
    expect(here.store.pending()).toHaveLength(1);
  });

  it('別の製品の暗号文を返しても、送信待ちも控えも替えない', async () => {
    const { server, here, mine, id } = await pair();
    await mine.edit().save(input({ name: 'よつば加湿器' }));
    await here.idle();
    await mine.sync({ fresh: true });
    const other = [...server.products.values()].find((state) => state.id !== id);
    if (other?.record == null) throw new Error('ない');
    server.offline = true;
    await save(here, mine, id, { model: 'RC-55K' });
    server.offline = false;
    server.place({ ...other, id, version: 2 });
    await flush(mine);
    expect(names(mine)).toEqual(['ほしぞら炊飯器', 'よつば加湿器']);
    expect(mine.state().entries.find((found) => found.id === id)?.product.model).toBe('RC-55K');
    expect(here.store.pending()).toHaveLength(1);
    expect(mine.state().unread).toBe(1);
  });

  it('書くたびに「世代が変わった」と返し、一覧の世代は同じでも、送り続けずに残す', async () => {
    const { server, account } = await pair();
    const device = new FakeDevice(server, [account.accountId]);
    let puts = 0;
    const api: LibraryApi = {
      ...server.api,
      put: (vaultId, write) => {
        puts += 1;
        return server.api.put(vaultId, { ...write, generation: write.generation + 1 });
      },
    };
    const library = device.tab({ api });
    library.open(account);
    await library.sync();
    await device.idle();
    await library.edit(only(library).id).save(input({ model: 'RC-55K' }));
    await device.idle();
    expect(puts).toBeGreaterThan(0);
    expect(puts).toBeLessThanOrEqual(5);
    expect(device.store.pending()).toHaveLength(1);
    expect(only(library).product.model).toBe('RC-55K');
  });
});

describe('送っている途中で閉じる', () => {
  it('書けた返事が、閉じた後に届いても、開き直して 2 重に書かない', async () => {
    const { server, here, mine, id, account } = await pair();
    const held = server.hold('put');
    const entry = only(mine);
    await mine.edit(id).save(input({ name: entry.product.name, model: 'RC-55K' }));
    await held.reached;
    mine.close();
    held.release();
    await here.idle();
    const again = await here.open(account);
    await flush(again);
    expect(server.writes.size).toBe(2);
    expect(only(again).product.model).toBe('RC-55K');
    expect(again.state().unsent).toBe(0);
  });

  it('2 つのタブが同時に別の項目を保存しても、両方残る', async () => {
    const { here, mine, id, account, server } = await pair();
    const second = await here.open(account);
    const name = 'ほしぞら炊飯器';
    server.offline = true;
    const first = mine.edit(id);
    const other = second.edit(id);
    await Promise.all([
      first.save(input({ name, model: 'RC-55K' })),
      other.save(input({ name, maker: 'ミナト電機' })),
    ]);
    await here.idle();
    server.offline = false;
    await flush(second);
    await flush(mine);
    expect(only(mine).product).toMatchObject({ model: 'RC-55K', maker: 'ミナト電機' });
    expect(here.store.pending()).toEqual([]);
  });
});

describe('1 日の上限', () => {
  /** 上限に達したサーバー。消すことだけは通す */
  async function limited() {
    const set = await pair();
    const { server, here, account } = set;
    let reached = false;
    const { api } = server;
    const library = here.tab({
      api: {
        ...api,
        put: (vaultId, write) =>
          reached && !write.deleted
            ? Promise.reject(new LibraryError('daily-limit'))
            : api.put(vaultId, write),
      },
    });
    library.open(account);
    await library.sync();
    await library.edit().save(input({ name: 'よつば加湿器' }));
    await flush(library);
    const [first, second] = library.state().entries;
    if (!first || !second) throw new Error('製品がない');
    reached = true;
    await save(here, library, first.id, { model: 'RC-55K' });
    return { ...set, library, first, second };
  }

  it('編集が止まっていても、後ろに並んだ削除は送る', async () => {
    const { server, here, library, second } = await limited();
    await library.remove(second);
    await here.idle();
    expect(server.products.get(second.id)?.record).not.toBeNull();
    expect(server.products.get(second.id)).toMatchObject({ deletedAt: server.time });
    expect(library.state().unsent).toBe(1);
  });

  it('送れなかった編集の後に、その製品を消しても送る', async () => {
    const { server, here, library, first } = await limited();
    const [entry] = library.state().entries.filter(({ id }) => id === first.id);
    await library.remove(entry ?? first);
    await here.idle();
    expect(server.products.get(first.id)).toMatchObject({ deletedAt: server.time });
    expect(library.state().unsent).toBe(0);
  });
});

describe('覚えない端末で開いた後に、覚える形で開き直す', () => {
  async function carried(remembered: boolean) {
    const server = new FakeLibraryServer();
    const account = await newAccount('hanako');
    const device = new FakeDevice(server, []);
    const library = device.tab();
    library.open({ ...account, remembered: false });
    await library.sync();
    server.offline = true;
    await library.edit().save(input());
    await device.idle();
    if (remembered) device.remembered = [account.accountId];
    return { server, account, device, library };
  }

  it('メモリだけにあった送信待ちを、端末に置いて続きから送る', async () => {
    const { server, account, device, library } = await carried(true);
    library.open(account);
    await library.sync();
    await device.idle();
    expect(names(library)).toEqual(['ほしぞら炊飯器']);
    expect(device.store.pending()).toHaveLength(1);
    server.offline = false;
    await flush(library);
    expect(server.products.size).toBe(1);
    expect(device.store.pending()).toEqual([]);
  });

  it('端末に書けなければ、メモリに残して送る', async () => {
    const { server, account, device, library } = await carried(true);
    device.store.full = true;
    library.open(account);
    await library.sync();
    expect(library.state()).toMatchObject({ unsent: 1, kept: false });
    server.offline = false;
    await flush(library);
    expect(server.products.size).toBe(1);
  });

  it('開き直しが続いても、別の人が開いた後には出さない', async () => {
    const { account, library } = await carried(true);
    library.open(account);
    library.open({ ...account, remembered: false });
    await library.sync();
    expect(library.state().unsent).toBe(1);
    library.open({ ...(await newAccount('taro')), remembered: false });
    await library.sync();
    expect(library.state().unsent).toBe(0);
    expect(names(library)).toEqual([]);
  });

  it('同じ製品がほかのタブでも変わっていたら、どちらも消さない', async () => {
    const { server, account, here, mine, id } = await pair();
    const memory = here.tab();
    memory.open({ ...account, remembered: false });
    await memory.sync();
    server.offline = true;
    await save(here, memory, id, { model: 'RC-1' });
    await save(here, mine, id, { model: 'RC-2' });
    memory.open(account);
    await memory.sync();
    expect(
      memory
        .state()
        .entries.map(({ product }) => product.model)
        .sort(),
    ).toEqual(['RC-1', 'RC-2']);
  });
});

it('保存の途中で閉じて、どこにも残らなければ、保存したと言わない', async () => {
  const { server, account, here } = await pair();
  const library = here.tab();
  library.open({ ...account, remembered: false });
  await library.sync();
  server.offline = true;
  const saving = library.edit().save(input());
  library.close();
  expect(await saving).toMatchObject({ status: 'failed' });
});

it('控えだけが書けなくても、送り終えた分を端末から消し、繰り返し送らない', async () => {
  const { server, account, here } = await pair();
  let copiesFull = false;
  const real = here.store;
  const store: LibraryStore = {
    retain: (accountIds) => real.retain(accountIds),
    admit: (accountId, vaultIds) => real.admit(accountId, vaultIds),
    load: (accountId, vaultId, ids) => real.load(accountId, vaultId, ids),
    preferences: (accountId) => real.preferences(accountId),
    keepPreferences: (accountId, chosen) => real.keepPreferences(accountId, chosen),
    keepProfile: (place, profile) => real.keepProfile(place, profile),
    profile: (place) => real.profile(place),
    unsent: () => real.unsent(),
    discard: (accountId, revisions) => real.discard(accountId, revisions),
    forgetVault: (place) => real.forgetVault(place),
    takeRenewal: (...args) => real.takeRenewal(...args),
    keepChunk: (...chunk) => real.keepChunk(...chunk),
    chunk: (place, id, index) => real.chunk(place, id, index),
    touchFile: (place, id, openedAt) => real.touchFile(place, id, openedAt),
    dropFiles: (place, ids) => real.dropFiles(place, ids),
    onDevice: (place) => real.onDevice(place),
    place: (place, id, fileIds) => real.place(place, id, fileIds),
    renewPlaced: (place, id, fileIds) => real.renewPlaced(place, id, fileIds),
    rehome: (...args) => real.rehome(...args),
    transfer: (...args) => real.transfer(...args),
    trimFiles: (limit) => real.trimFiles(limit),
    sweepFiles: (accountId, before) => real.sweepFiles(accountId, before),
    makeRoom: (bytes) => real.makeRoom(bytes),
    update: (accountId, vaultId, ids, change) =>
      real.update(accountId, vaultId, ids, (stored) => {
        const next = change(stored);
        const copies = new Map(stored.products.map(({ id, copy }) => [id, JSON.stringify(copy)]));
        const grows = next?.put.some(
          ({ id, copy }) => copy && JSON.stringify(copy) !== copies.get(id),
        );
        if (copiesFull && grows) throw new Error('full');
        return next;
      }),
  };
  const library = here.tab({ store });
  library.open(account);
  await library.sync();
  copiesFull = true;
  const before = server.sent.length;
  await library.edit(only(library).id).save(input({ model: 'RC-55K' }));
  await here.idle();
  expect(server.sent.length - before).toBe(1);
  expect(here.store.pending()).toEqual([]);
  expect(only(library).product.model).toBe('RC-55K');
});

it('すべて送れたかは、待つ間に別の人が開いたら、いいえと答える', async () => {
  const { server, here, mine, id } = await pair();
  const held = server.hold('put');
  await mine.edit(id).save(input({ model: 'RC-55K' }));
  await held.reached;
  const flushing = mine.flush();
  mine.open(await newAccount('taro'));
  held.release();
  expect(await flushing).toBe(false);
  await here.idle();
  expect(await mine.flush()).toBe(true);
});

describe('書けた後に、端末に書けなくなったとき', () => {
  it.each([
    ['次がない', false],
    ['次がある', true],
  ])('間を空けて送り直し、続けては送らない: %s', async (_name, hasNext) => {
    const { server, here, mine, id } = await pair();
    const before = server.sent.length;
    const held = server.hold('put');
    await mine.edit(id).save(input({ model: 'RC-55K' }));
    await held.reached;
    if (hasNext) await mine.edit(id).save(input({ model: 'RC-99' }));
    here.store.full = true;
    held.release();
    await here.idle();
    // 送っている間に保存した分だけ、もう 1 度試す
    expect(server.sent.length - before).toBe(hasNext ? 2 : 1);
    for (let count = 0; count < 3; count += 1) {
      const sent = server.sent.length;
      expect([...here.timers.values()]).toMatchObject([{ delay: expect.any(Number) as number }]);
      await here.retry();
      expect(server.sent.length - sent).toBe(1);
    }
    expect([...here.timers.values()].map(({ delay }) => delay)).toEqual([5 * 60_000]);
    expect(here.store.pending()).toHaveLength(1);

    here.store.full = false;
    await here.retry();
    expect(here.store.pending()).toEqual([]);
    expect(only(mine).product.model).toBe(hasNext ? 'RC-99' : 'RC-55K');
    // 同じ送信の ID なので、2 重には書かない
    expect(server.writes.size).toBe(hasNext ? 3 : 2);
  });

  it('ほかの製品が書けていても、書けない製品を続けて送らない', async () => {
    const { server, here, account } = await pair();
    const { api } = server;
    let tries = 0;
    let broken = '';
    const library = here.tab({
      api: {
        ...api,
        put: (vaultId, write) => {
          if (write.productId !== broken) return api.put(vaultId, write);
          tries += 1;
          return Promise.reject(new LibraryError('trouble'));
        },
      },
    });
    library.open(account);
    await library.sync();
    broken = only(library).id;
    server.offline = true;
    await library.edit(broken).save(input({ model: 'RC-55K' }));
    await library.edit().save(input({ name: 'よつば加湿器' }));
    await here.idle();
    server.offline = false;
    tries = 0;
    await here.retry();
    expect(server.products.size).toBe(2);
    expect(tries).toBe(1);
  });
});
