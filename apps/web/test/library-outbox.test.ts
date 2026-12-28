// 送信待ち・送り直し・変更の重なり。製品は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import type { Product } from '@torisetsu/domain/library';
import { LibraryError, type LibraryErrorCode } from '../src/contexts/library/application/ports.ts';
import type { Waiting } from '../src/contexts/library/application/state.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  names,
  newAccount,
  only,
  sealJson,
} from './support/library.ts';

const DAY = 24 * 60 * 60_000;

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;
let other: FakeDevice;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  other = new FakeDevice(server, ['hanako']);
});

/** いま出ている内容から、一部だけを直して保存する */
function edit(library: Library, part: Parameters<typeof input>[0], entry = only(library)) {
  const editor = library.edit(entry.id);
  return editor.save({ ...toInput(editor.start), ...part });
}

async function add(library: Library, part = {}): Promise<void> {
  expect(await library.edit().save(input(part))).toMatchObject({ status: 'saved' });
  await flush(library);
}

function choice(entry: ProductEntry): Extract<Waiting, { step: 'choose' }> {
  if (entry.waiting?.step !== 'choose') throw new Error('重なっていない');
  return entry.waiting;
}
function seenOf({ waiting }: ProductEntry): string {
  if (!waiting || !('seen' in waiting)) throw new Error('選ぶものがない');
  return waiting.seen;
}

/** 2 台に同じ製品を置いて、2 台目の変更だけを先に送り、1 台目を電波のない所で直す */
async function overlap(
  mine: (library: Library) => Promise<unknown>,
  theirs: (library: Library) => Promise<unknown>,
  from = {},
) {
  const first = await device.open(hanako);
  await add(first, from);
  const second = await other.open(hanako);
  server.offline = true;
  await mine(first);
  await device.idle();
  server.offline = false;
  await theirs(second);
  await flush(second);
  await flush(first);
  return { first, second };
}

describe('つながっていないとき', () => {
  it('登録・編集・削除・戻すができ、画面を開き直しても残り、つながったら送る', async () => {
    const library = await device.open(hanako);
    await add(library, { name: '前からある製品' });
    const { id } = only(library);
    server.offline = true;
    expect(await library.edit().save(input({ name: '足した製品' }))).toMatchObject({
      status: 'saved',
    });
    await edit(
      library,
      { name: '直した製品' },
      library.state().entries.find((entry) => entry.id === id),
    );
    expect(library.state()).toMatchObject({ unsent: 2, kept: true });

    const again = await device.open(hanako);
    expect(names(again)).toEqual(['直した製品', '足した製品']);
    const added = again.state().entries.find(({ product }) => product.name === '足した製品');
    if (!added) throw new Error('製品がない');
    expect(await again.remove(added)).toBeNull();
    const removed = again.state().entries.find((entry) => entry.id === added.id);
    expect(removed?.product.deletedAt).toBeDefined();
    if (removed) await again.restore(removed);

    server.offline = false;
    await again.sync();
    await device.idle();
    expect(again.state()).toMatchObject({ unsent: 0 });
    expect(names(await other.open(hanako))).toEqual(['直した製品', '足した製品']);
    expect(device.store.pending()).toEqual([]);
  });

  it('1 度も受け取れていない端末で登録しても、つながったら送る', async () => {
    server.offline = true;
    const library = await device.open(hanako);
    await library.edit().save(input());
    server.offline = false;
    await device.retry();
    expect(library.state().unsent).toBe(0);
    expect(server.products.size).toBe(1);
  });

  it('元に戻しただけなら、送るものを残さない', async () => {
    const library = await device.open(hanako);
    await add(library);
    server.offline = true;
    await edit(library, { name: '直した名前' });
    await edit(library, { name: 'ほしぞら炊飯器' });
    expect(library.state().unsent).toBe(0);
    await library.remove(only(library));
    await library.restore(only(library));
    expect(library.state().unsent).toBe(0);
  });

  it('消すときは、まだ送っていない編集を混ぜない', async () => {
    const library = await device.open(hanako);
    await add(library);
    server.offline = true;
    await edit(library, { name: '送っていない名前' });
    await library.remove(only(library));
    server.offline = false;
    await flush(library);
    expect(only(await other.open(hanako)).product).toMatchObject({
      name: 'ほしぞら炊飯器',
      deletedAt: server.time,
    });
  });
});

describe('送る', () => {
  it('応答を捨てて送り直しても、1 回分だけ書く', async () => {
    const library = await device.open(hanako);
    server.lose('put');
    await library.edit().save(input());
    await device.idle();
    expect(only(library).waiting).toMatchObject({ step: 'send' });
    server.lose('put');
    await device.retry();
    await device.retry();
    expect(library.state().unsent).toBe(0);
    expect(server.sent).toHaveLength(3);
    expect(new Set(server.sent.map(({ writeId }) => writeId)).size).toBe(1);
    expect(server.sent[2]).toEqual(server.sent[0]);
    expect(only(library).version).toBe(1);
  });

  it('応答を失った後に画面を開き直しても、同じ中身を同じ ID で送る', async () => {
    const library = await device.open(hanako);
    server.lose('put');
    await library.edit().save(input());
    await device.idle();
    library.close();
    const again = await device.open(hanako);
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(only(again)).toMatchObject({ version: 1, waiting: null });
  });

  it('送り始めた印は、要求を出す前に端末に書く。書けなければ送らない', async () => {
    const library = await device.open(hanako);
    let started: unknown = null;
    server.before = (method) => {
      if (method === 'put') started = device.store.pending()[0]?.started;
    };
    await library.edit().save(input());
    await device.idle();
    expect(started).toEqual({ at: server.time, generation: 1 });

    server.offline = true;
    await edit(library, { name: '直した名前' });
    await device.idle();
    const [pending] = device.store.pending();
    expect(pending?.started).not.toBeNull();
    server.offline = false;
    const sent = server.sent.length;
    const [key] = device.store.outbox.keys();
    if (key && pending) device.store.outbox.set(key, { ...pending, started: null });
    device.store.full = true;
    await library.sync();
    await device.idle();
    expect(server.sent).toHaveLength(sent);
    expect(library.state()).toMatchObject({ storageFailed: true, unsent: 1 });
  });

  it.each([1, 2])(
    '送っている間に直したものは、結果を確かめてから次の版で送る: %i 回',
    async (n) => {
      const library = await device.open(hanako);
      const gate = server.hold('put');
      const saved = library.edit();
      await saved.save(input());
      await gate.reached;
      for (let count = 1; count <= n; count++) {
        await edit(library, { name: `直した名前 ${String(count)}` });
      }
      expect(device.store.pending()).toMatchObject([
        { mine: { version: 1 }, next: { version: 2 } },
      ]);
      gate.release();
      await flush(library);
      expect(only(library)).toMatchObject({
        version: 2,
        waiting: null,
        product: { name: `直した名前 ${String(n)}` },
      });
      expect(server.sent.map(({ baseVersion }) => baseVersion)).toEqual([0, 1]);
    },
  );

  it('送っている間に直した後で応答が失われても、どちらも消えない', async () => {
    const library = await device.open(hanako);
    await add(library);
    const gate = server.hold('put');
    server.lose('put');
    await edit(library, { maker: 'ほしぞら電機' });
    await gate.reached;
    await edit(library, { model: 'HZ-200' });
    gate.release();
    await device.idle();
    const again = await device.open(hanako);
    expect(only(again).product).toMatchObject({ maker: 'ほしぞら電機', model: 'HZ-200' });
    expect(only(again)).toMatchObject({ version: 3, waiting: null });
  });

  it('送っている間に消したら、書けた後で消す', async () => {
    const library = await device.open(hanako);
    await add(library);
    const gate = server.hold('put');
    await edit(library, { maker: 'ほしぞら電機' });
    await gate.reached;
    await library.remove(only(library));
    gate.release();
    await flush(library);
    const [state] = server.products.values();
    expect(state).toMatchObject({ version: 3, deletedAt: server.time });
  });

  it('2 つのタブが同時に送ろうとしても、1 回だけ送る', async () => {
    const [left, right] = [await device.open(hanako), await device.open(hanako)];
    server.offline = true;
    await left.edit().save(input());
    await device.idle();
    server.offline = false;
    const before = server.sent.length;
    await Promise.all([left.sync(), right.sync()]);
    await device.idle();
    expect(server.sent).toHaveLength(before + 1);
    expect(left.state().unsent + right.state().unsent).toBe(0);
  });

  it.each<LibraryErrorCode>(['unreachable', 'too-many-requests', 'daily-limit', 'trouble'])(
    '待てば送れる失敗では、間を空けて同じものを送り直す: %s',
    async (code) => {
      const library = await device.open(hanako);
      server.fail('put', code);
      await library.edit().save(input());
      await device.idle();
      expect(only(library).waiting).toMatchObject({ step: 'send' });
      expect([...device.timers.values()]).toHaveLength(1);
      await device.retry();
      expect(library.state().unsent).toBe(0);
    },
  );

  it('続けて失敗したら、間を長くする', async () => {
    const library = await device.open(hanako);
    server.offline = true;
    await library.edit().save(input());
    await device.idle();
    const delays: number[] = [];
    for (let count = 0; count < 5; count++) {
      delays.push(...[...device.timers.values()].map(({ delay }) => delay));
      await device.retry();
    }
    expect(delays).toEqual([5_000, 15_000, 60_000, 300_000, 300_000]);
  });

  it('ログインが切れていたら、何も消さずに確かめ直しを頼む。その後に送る', async () => {
    const library = await device.open(hanako);
    server.fail('put', 'unauthenticated');
    await library.edit().save(input());
    await device.idle();
    expect(device.lostSessions).toHaveLength(1);
    expect(library.state().unsent).toBe(1);
    expect(device.timers.size).toBe(0);
    await library.sync();
    await device.idle();
    expect(library.state().unsent).toBe(0);
  });

  it('一覧を受け取るときにログインが切れていても、すぐに確かめ直しを頼む', async () => {
    const library = await device.open(hanako);
    server.fail('list', 'unauthenticated');
    expect(await library.sync()).toBe('unauthenticated');
    expect(device.lostSessions).toHaveLength(1);
  });

  it.each<LibraryErrorCode>(['too-many-products', 'storage-full', 'rejected'])(
    '送り直しても変わらない失敗は、脇に置いて次の製品へ進む: %s',
    async (code) => {
      const library = await device.open(hanako);
      server.offline = true;
      await library.edit().save(input({ name: '断られる製品' }));
      await library.edit().save(input({ name: '次の製品' }));
      await device.idle();
      server.offline = false;
      server.fail('put', code);
      await flush(library);
      expect(server.products.size).toBe(1);
      const refused = library.state().entries.find(({ waiting }) => waiting);
      if (!refused) throw new Error('脇に置いていない');
      expect(refused.waiting).toMatchObject({ step: 'refused', reason: code });

      // 人が見るまでは、送り直さない
      const sent = server.sent.length;
      await flush(library);
      expect(server.sent).toHaveLength(sent);
      expect(await library.retry(refused.id, seenOf(refused))).toBeNull();
      await flush(library);
      expect(library.state().unsent).toBe(0);
      expect(names(library)).toEqual(['断られる製品', '次の製品']);
    },
  );

  it('断られたものを直して保存すると、新しく送る', async () => {
    const library = await device.open(hanako);
    server.fail('put', 'storage-full');
    await library.edit().save(input());
    await device.idle();
    await edit(library, { name: '短い' });
    await flush(library);
    expect(only(library)).toMatchObject({ waiting: null, product: { name: '短い' } });
  });

  it('捨てると決めたら、送らずに消す。見せた後に変わっていたら捨てない', async () => {
    const library = await device.open(hanako);
    server.fail('put', 'storage-full');
    await library.edit().save(input());
    await device.idle();
    const seen = seenOf(only(library));
    const { id } = only(library);
    server.fail('put', 'storage-full');
    await edit(library, { name: '直した名前' });
    await device.idle();
    expect(await library.discard(id, seen)).toBe('changed');
    expect(names(library)).toEqual(['直した名前']);
    expect(await library.discard(id, seenOf(only(library)))).toBeNull();
    expect(names(library)).toEqual([]);
    expect(device.store.pending()).toEqual([]);
  });

  it('見ることだけのアカウントでは、何も消さずに止まる', async () => {
    const library = await device.open(hanako);
    server.fail('put', 'read-only');
    await library.edit().save(input());
    await device.idle();
    expect(library.state().unsent).toBe(1);
    expect(device.timers.size).toBe(0);
  });

  it('大きすぎる記録は、短くならなければ、保存するときに断る。消すことはできる', async () => {
    const library = await device.open(hanako);
    await add(library);
    const { id, product } = only(library);
    const json = JSON.stringify({ ...product, 知らない項目: 'あ'.repeat(10_600) });
    await server.write(hanako, id, 2, json);
    await library.sync();
    expect(await edit(library, { name: '長く直した名前'.repeat(10) })).toEqual({
      status: 'failed',
      problem: 'too-large',
    });
    expect(library.state().unsent).toBe(0);
    expect(await library.remove(only(library))).toBeNull();
    await flush(library);
    expect(library.state().unsent).toBe(0);
  });
});

describe('使っているファイル', () => {
  const file = (id: string) => ({
    id,
    key: 'A'.repeat(43),
    type: 'pdf',
    size: 1000,
    pages: 1,
  });
  const paper = (files: string[], part = {}) => ({
    id: crypto.randomUUID(),
    type: 'manual',
    name: '説明書',
    files: files.map(file),
    ...part,
  });
  const [used = '', removed = '', added = ''] = Array.from({ length: 3 }, () =>
    crypto.randomUUID(),
  );

  /** ファイルを足せる画面が、製品に書類を付けた */
  async function withPapers(library: Library) {
    await add(library);
    const { id, product } = only(library);
    const papers = [paper([used]), paper([removed], { deletedAt: server.time })];
    server.attach(id, used);
    await server.write(hanako, id, 2, JSON.stringify({ ...product, documents: papers }));
    await library.sync();
    return { id, papers };
  }

  it('直す・消す・戻すときに、消した書類の分を除いて送る', async () => {
    const library = await device.open(hanako);
    await withPapers(library);
    await edit(library, { name: '直した名前' });
    await flush(library);
    await library.remove(only(library));
    await flush(library);
    await library.restore(only(library));
    await flush(library);
    expect(server.sent.map(({ fileIds, deleted }) => ({ fileIds, deleted }))).toEqual([
      { fileIds: [], deleted: false },
      { fileIds: [used], deleted: false },
      { fileIds: [used], deleted: true },
      { fileIds: [used], deleted: false },
    ]);
  });

  it('ほかの端末が足した書類とまとめたら、その分も送る', async () => {
    const library = await device.open(hanako);
    const { id, papers } = await withPapers(library);
    const { product } = only(library);
    server.offline = true;
    await edit(library, { name: '直した名前' });
    await device.idle();
    server.offline = false;
    const documents = [...papers, paper([added])];
    server.attach(id, added);
    await server.write(hanako, id, 3, JSON.stringify({ ...product, documents }));
    await flush(library);
    expect(only(library)).toMatchObject({ version: 4, waiting: null });
    expect(server.sent.at(-1)?.fileIds).toEqual([used, added]);
  });

  it('新しい画面が送り始めた知らない形の記録は、送らずに残し、更新を促す', async () => {
    const library = await device.open(hanako);
    await withPapers(library);
    server.fail('put');
    await edit(library, { name: '直した名前' });
    await device.idle();
    const [pending] = device.store.pending();
    if (!pending?.started) throw new Error('送り始めていない');
    const newer = { ...(only(library).product as Product), format: 2 };
    const record = await sealJson(hanako, only(library).id, 3, JSON.stringify(newer));
    const [key = ''] = device.store.outbox.keys();
    device.store.outbox.set(key, {
      ...pending,
      revision: 'new',
      mine: { ...pending.mine, record },
    });
    const count = server.sent.length;
    const again = await device.open(hanako);
    await device.retry();
    expect(only(again)).toMatchObject({ waiting: { step: 'update-required' } });
    expect(server.sent).toHaveLength(count);
    expect(device.store.pending()).toHaveLength(1);
  });
});

describe('空きが足りないとき', () => {
  it('書けなければ、保存できていないと伝え、送信待ちは消さない', async () => {
    const library = await device.open(hanako);
    server.offline = true;
    await library.edit().save(input({ name: '残る製品' }));
    await device.idle();
    device.store.full = true;
    const editor = library.edit();
    expect(await editor.save(input({ name: '次の製品' }))).toEqual({
      status: 'failed',
      problem: 'not-kept',
    });
    expect(names(library)).toEqual(['残る製品']);
    device.store.full = false;
    expect(await editor.save(input({ name: '次の製品' }))).toMatchObject({ status: 'saved' });
    server.offline = false;
    await flush(library);
    expect(server.products.size).toBe(2);
  });
});

describe('覚えない端末', () => {
  it('端末には何も置かず、メモリから送る', async () => {
    device.remembered = [];
    const library = await device.open({ ...hanako, remembered: false });
    server.fail('put');
    await library.edit().save(input());
    await device.idle();
    expect(library.state()).toMatchObject({ kept: false, unsent: 1 });
    expect([...device.store.vaults, ...device.store.outbox]).toEqual([]);
    await device.retry();
    expect(library.state().unsent).toBe(0);
  });

  it('前に覚えていたときの送信待ちが残っていれば、引き継いで送り、端末から消す', async () => {
    server.offline = true;
    const before = await device.open(hanako);
    await before.edit().save(input());
    await device.idle();
    before.close();
    device.remembered = [];
    await before.tidy();
    expect(device.store.vaults.size).toBe(0);
    const library = await device.open({ ...hanako, remembered: false });
    expect(names(library)).toEqual(['ほしぞら炊飯器']);
    expect(device.store.pending()).toHaveLength(1);
    server.offline = false;
    await flush(library);
    await device.idle();
    expect(server.products.size).toBe(1);
    expect(device.store.pending()).toEqual([]);
  });
});

describe('変更の重なり', () => {
  it('2 つのタブで別の項目を直しても、どちらも残る', async () => {
    const left = await device.open(hanako);
    await add(left);
    const right = await device.open(hanako);
    server.offline = true;
    const [a, b] = [left.edit(only(left).id), right.edit(only(right).id)];
    await a.save({ ...toInput(a.start), maker: 'ほしぞら電機' });
    expect(await b.save({ ...toInput(b.start), model: 'HZ-200' })).toMatchObject({
      status: 'saved',
    });
    server.offline = false;
    await flush(left);
    await device.idle();
    const expected = { maker: 'ほしぞら電機', model: 'HZ-200' };
    expect(only(left).product).toMatchObject(expected);
    expect(only(right).product).toMatchObject(expected);
    expect(only(await other.open(hanako)).product).toMatchObject(expected);
  });

  it('2 つのタブで同じ項目を直したら、後から保存するほうに選んでもらう', async () => {
    const left = await device.open(hanako);
    await add(left);
    const right = await device.open(hanako);
    server.offline = true;
    const editor = right.edit(only(right).id);
    await edit(left, { name: '左の名前' });
    const entered = { ...toInput(editor.start), name: '右の名前', maker: 'ほしぞら電機' };
    const result = await editor.save(entered);
    if (result.status !== 'overlapped') throw new Error('重なっていない');
    expect(result.overlap).toMatchObject({
      origin: 'screen',
      conflicts: [{ key: 'name', mine: '右の名前', theirs: '左の名前' }],
    });
    expect(names(right)).toEqual(['左の名前']);

    // 選ぶ間にまた変わっていたら、もう一度見せる
    await edit(left, { name: '左の新しい名前' });
    const { seen } = result.overlap;
    const again = await editor.save(entered, { choices: { name: 'theirs' }, seen });
    if (again.status !== 'overlapped') throw new Error('見せ直していない');
    const chosen = { choices: { name: 'theirs' }, seen: again.overlap.seen } as const;
    expect(await editor.save(entered, chosen)).toMatchObject({ status: 'saved' });
    server.offline = false;
    await flush(right);
    expect(only(right).product).toMatchObject({ name: '左の新しい名前', maker: 'ほしぞら電機' });
  });

  it('編集している間にほかの端末の変更を受け取っても、直していない項目を戻さない', async () => {
    const first = await device.open(hanako);
    await add(first);
    const second = await other.open(hanako);
    const editor = first.edit(only(first).id);
    await edit(second, { maker: 'ほしぞら電機' });
    await flush(second);
    await first.sync();
    const saved = await editor.save({ ...toInput(editor.start), model: 'HZ-200' });
    expect(saved).toMatchObject({ status: 'saved' });
    await flush(first);
    expect(only(first).product).toMatchObject({ maker: 'ほしぞら電機', model: 'HZ-200' });
  });

  it('編集している間に完全に消されたら、伝えてから、新しい製品として登録する', async () => {
    const first = await device.open(hanako);
    await add(first);
    const second = await other.open(hanako);
    const before = only(first).id;
    const editor = first.edit(before);
    await second.remove(only(second));
    await flush(second);
    await second.purge(only(second));
    await first.sync();
    const entered = { ...toInput(editor.start), name: '直した名前' };
    expect(await editor.save(entered)).toEqual({ status: 'gone' });
    expect(await editor.save(entered)).toMatchObject({ status: 'saved' });
    await flush(first);
    expect(only(first)).toMatchObject({ waiting: null, product: { name: '直した名前' } });
    expect(only(first).id).not.toBe(before);
  });

  it('片方だけが変えた項目は、自動でまとめる', async () => {
    const { first, second } = await overlap(
      (library) => edit(library, { maker: 'ほしぞら電機' }),
      (library) => edit(library, { model: 'HZ-200', purchasedOn: '2026-03-14' }),
    );
    const expected = { maker: 'ほしぞら電機', model: 'HZ-200', purchasedOn: '2026-03-14' };
    expect(only(first)).toMatchObject({ version: 3, waiting: null, product: expected });
    await second.sync();
    expect(only(second).product).toMatchObject(expected);
  });

  it('両方が同じ値にしたら、送らずに片付ける', async () => {
    const { first } = await overlap(
      (library) => edit(library, { name: '同じ名前' }),
      (library) => edit(library, { name: '同じ名前' }),
    );
    expect(only(first)).toMatchObject({ version: 2, waiting: null });
  });

  it.each(['mine', 'theirs'] as const)(
    '両方が別の値にしたら、選ぶまで自分の値を出し、選んだほうで送る: %s',
    async (side) => {
      const { first, second } = await overlap(
        (library) => edit(library, { model: 'HZ-1', maker: '自分のメーカー' }),
        (library) => edit(library, { model: 'HZ-2', purchasedOn: '2026-03-14' }),
        { model: 'HZ-0' },
      );
      const entry = only(first);
      expect(entry.product).toMatchObject({ model: 'HZ-1' });
      const waiting = choice(entry);
      expect(waiting).toMatchObject({
        origin: 'device',
        conflicts: [{ key: 'model', mine: 'HZ-1', theirs: 'HZ-2' }],
      });
      expect(await first.choose(entry.id, waiting.seen, { model: side })).toBeNull();
      await flush(first);
      const expected = {
        model: side === 'mine' ? 'HZ-1' : 'HZ-2',
        maker: '自分のメーカー',
        purchasedOn: '2026-03-14',
      };
      expect(only(first)).toMatchObject({ waiting: null, product: expected });
      await second.sync();
      expect(only(second).product).toMatchObject(expected);
    },
  );

  it('選んでいる間に相手がまた変わったら、使わずに見せ直す', async () => {
    const { first, second } = await overlap(
      (library) => edit(library, { model: 'HZ-1' }),
      (library) => edit(library, { model: 'HZ-2' }),
    );
    const { seen } = choice(only(first));
    await edit(second, { model: 'HZ-3' });
    await flush(second);
    await first.sync();
    expect(await first.choose(only(first).id, seen, { model: 'theirs' })).toBe('changed');
    expect(choice(only(first)).conflicts).toMatchObject([{ theirs: 'HZ-3' }]);
  });

  const maker = { id: crypto.randomUUID(), type: 'maker', startsOn: '', endsOn: '' } as const;
  it.each([
    ['自分', true],
    ['相手', false],
  ])('保証を片方が消し、もう片方が直したら、直したほうを残す: %s が消す', async (_name, mine) => {
    const remove = (library: Library) =>
      edit(library, { warranties: [{ ...maker, term: 'none' }] });
    const change = (library: Library) => edit(library, { warranties: [{ ...maker, term: 24 }] });
    const { first } = await overlap(mine ? remove : change, mine ? change : remove, {
      warranties: [{ ...maker, term: 12 }],
    });
    expect(only(first)).toMatchObject({
      waiting: null,
      product: { warranties: [{ id: maker.id, months: 24 }] },
    });
  });

  it('保証を両方が別の値にしたら、1 つの項目として選んでもらう', async () => {
    const { first } = await overlap(
      (library) => edit(library, { warranties: [{ ...maker, term: 24 }] }),
      (library) => edit(library, { warranties: [{ ...maker, term: 36 }] }),
      { warranties: [{ ...maker, term: 12 }] },
    );
    expect(choice(only(first)).conflicts).toMatchObject([
      { item: 'warranty', mine: { months: 24 }, theirs: { months: 36 } },
    ]);
  });

  it.each([
    ['自分が消し、捨てる', true, 'mine'],
    ['自分が消し、戻す', true, 'theirs'],
    ['相手が消し、戻す', false, 'mine'],
    ['相手が消し、捨てる', false, 'theirs'],
  ] as const)('片方が製品を消し、もう片方が直した: %s', async (_name, removed, side) => {
    const remove = (library: Library) => library.remove(only(library));
    const change = (library: Library) => edit(library, { name: '直した名前' });
    const { first } = await overlap(removed ? remove : change, removed ? change : remove);
    const waiting = choice(only(first));
    expect(waiting.conflicts).toEqual([
      { key: 'deletion', item: 'deletion', deletedBy: removed ? 'mine' : 'theirs' },
    ]);
    expect(await first.choose(only(first).id, waiting.seen, { deletion: side })).toBeNull();
    await flush(first);
    const discarded = removed === (side === 'mine');
    const { product } = only(await other.open(hanako));
    expect(product.deletedAt !== undefined).toBe(discarded);
    // 捨てるなら、まだ送っていない変更は送らない
    expect(product.name).toBe(discarded && !removed ? 'ほしぞら炊飯器' : '直した名前');
  });

  it('知らない項目が重なったら、送らずに残し、更新を促す', async () => {
    const first = await device.open(hanako);
    await add(first);
    const { id, product } = only(first);
    await server.write(hanako, id, 2, JSON.stringify({ ...product, color: '白' }));
    await first.sync();
    server.offline = true;
    await edit(first, { name: '直した名前' });
    await device.idle();
    server.offline = false;
    const [pending] = device.store.pending();
    if (!pending) throw new Error('送信待ちがない');
    // 新しい画面が、同じ端末で知らない項目を変えていた
    const mine = { ...(only(first).product as Product), color: '黒' };
    const record = await sealJson(hanako, id, 3, JSON.stringify(mine));
    const [key = ''] = device.store.outbox.keys();
    device.store.outbox.set(key, {
      ...pending,
      revision: 'new',
      started: null,
      mine: { ...pending.mine, record },
    });
    await server.write(hanako, id, 3, JSON.stringify({ ...product, color: '赤' }));
    const again = await device.open(hanako);
    expect(only(again)).toMatchObject({
      waiting: { step: 'update-required' },
      product: { name: '直した名前' },
    });
    expect(server.sent.every(({ baseVersion }) => baseVersion === 0)).toBe(true);
  });

  it('サーバーから完全に消えていたら、登録し直すか、捨てるかを選んでもらう', async () => {
    const purge = async (library: Library) => {
      await library.remove(only(library));
      await flush(library);
      expect(await library.purge(only(library))).toBeNull();
    };
    const { first } = await overlap((library) => edit(library, { name: '直した名前' }), purge);
    const entry = only(first);
    expect(entry).toMatchObject({ waiting: { step: 'gone' }, product: { name: '直した名前' } });
    expect(await first.registerAgain(entry.id, seenOf(entry))).toBeNull();
    await flush(first);
    expect(only(first)).toMatchObject({ waiting: null, product: { name: '直した名前' } });
    expect(only(first).id).not.toBe(entry.id);
    expect(names(await other.open(hanako))).toEqual(['直した名前']);
  });

  it('まとめて送る間にまた版が進んでも、もう一度まとめる', async () => {
    const first = await device.open(hanako);
    await add(first);
    const second = await other.open(hanako);
    let races = 0;
    server.before = (method) => {
      if (method !== 'put' || races >= 2) return;
      races += 1;
      const { id, product } = only(second);
      server.time += 1;
      const json = JSON.stringify({ ...product, maker: `メーカー ${String(races)}` });
      return server.write(hanako, id, races + 1, json);
    };
    await edit(first, { model: 'HZ-200' });
    await flush(first);
    expect(races).toBe(2);
    expect(only(first)).toMatchObject({
      waiting: null,
      product: { maker: 'メーカー 2', model: 'HZ-200' },
    });
  });
});

describe('送信の ID の期限', () => {
  it('90 日を過ぎて結果が分からなければ、違う所をすべて選んでもらう', async () => {
    const { first, second } = await (async () => {
      const first = await device.open(hanako);
      await add(first);
      return { first, second: await other.open(hanako) };
    })();
    server.lose('put');
    await edit(first, { maker: '自分のメーカー' });
    await device.idle();
    await second.sync();
    await edit(second, { model: 'HZ-200' });
    await flush(second);
    server.time += 91 * DAY;
    server.writes.clear();
    const sent = server.sent.length;
    await flush(first);
    expect(server.sent).toHaveLength(sent);
    const waiting = choice(only(first));
    // 片方だけが変えたと分かるものも、自動ではまとめない
    expect(waiting).toMatchObject({
      origin: 'server',
      conflicts: [{ key: 'model', mine: undefined, theirs: 'HZ-200' }],
    });
    expect(await first.choose(only(first).id, waiting.seen, { model: 'theirs' })).toBeNull();
    await flush(first);
    expect(only(first)).toMatchObject({
      waiting: null,
      product: { maker: '自分のメーカー', model: 'HZ-200' },
    });
  });

  it('期限の前なら、同じ ID で送り直す', async () => {
    const library = await device.open(hanako);
    server.lose('put');
    await library.edit().save(input());
    await device.idle();
    server.time += 88 * DAY;
    await flush(library);
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(library.state().unsent).toBe(0);
  });
});

describe('世代が変わった', () => {
  /** 名前を直す前の時点に戻す */
  async function rolledBack() {
    const library = await device.open(hanako);
    await add(library);
    const before = new Map(server.products);
    await edit(library, { name: '新しい名前', maker: 'ほしぞら電機' });
    await flush(library);
    server.rollBack(before);
    await library.sync();
    return library;
  }

  it('手元の新しい変更を黙って替えずに、違う所をすべて選んでもらう', async () => {
    const library = await rolledBack();
    const waiting = choice(only(library));
    expect(only(library).product.name).toBe('新しい名前');
    expect(waiting).toMatchObject({
      origin: 'server',
      conflicts: [
        { key: 'name', mine: '新しい名前', theirs: 'ほしぞら炊飯器' },
        { key: 'maker', mine: 'ほしぞら電機', theirs: undefined },
      ],
    });
    const sent = server.sent.length;
    await flush(library);
    expect(server.sent).toHaveLength(sent);
    // 画面を開き直しても残っている
    const again = await device.open(hanako);
    const { id } = only(again);
    const choices = { name: 'mine', maker: 'theirs' } as const;
    expect(await again.choose(id, choice(only(again)).seen, choices)).toBeNull();
    await flush(again);
    expect(only(again)).toMatchObject({ version: 2, waiting: null });
    expect(only(again).product).toMatchObject({ name: '新しい名前' });
    expect(only(again).product).not.toHaveProperty('maker');
  });

  it('相手をすべて選べば、送らずに片付ける', async () => {
    const library = await rolledBack();
    const { seen } = choice(only(library));
    await library.choose(only(library).id, seen, { name: 'theirs', maker: 'theirs' });
    expect(only(library)).toMatchObject({ waiting: null, product: { name: 'ほしぞら炊飯器' } });
  });

  it('サーバーにない製品は、登録し直すか、捨てるかを選んでもらう', async () => {
    const library = await device.open(hanako);
    await add(library, { name: '残す製品' });
    await add(library, { name: '捨てる製品' });
    server.rollBack(new Map());
    await library.sync();
    expect(library.state()).toMatchObject({ unsent: 2 });
    for (const entry of library.state().entries) {
      expect(entry.waiting?.step).toBe('gone');
      const act = entry.product.name === '残す製品' ? library.registerAgain : library.discard;
      expect(await act(entry.id, seenOf(entry))).toBeNull();
    }
    await flush(library);
    expect(names(library)).toEqual(['残す製品']);
    expect(library.state().unsent).toBe(0);
    expect(server.products.size).toBe(1);
  });

  it('まだ送っていない編集も、自動ではまとめない', async () => {
    const library = await device.open(hanako);
    await add(library);
    server.offline = true;
    await edit(library, { maker: 'ほしぞら電機' });
    await device.idle();
    server.offline = false;
    server.rollBack(new Map(server.products));
    await library.sync();
    expect(choice(only(library))).toMatchObject({
      origin: 'server',
      conflicts: [{ key: 'maker', mine: 'ほしぞら電機' }],
    });
  });

  it('送ったときに分かっても、変更は残る。はじめて送る製品は、そのまま登録する', async () => {
    const library = await device.open(hanako);
    await add(library);
    server.rollBack(new Map(server.products));
    await library.edit().save(input({ name: '新しい製品' }));
    await flush(library);
    expect(names(library)).toEqual(['ほしぞら炊飯器', '新しい製品']);
    expect(library.state().unsent).toBe(0);
    server.rollBack(new Map(server.products));
    const [entry] = library.state().entries;
    await edit(library, { maker: 'ほしぞら電機' }, entry);
    await flush(library);
    const changed = library.state().entries.find(({ id }) => id === entry?.id);
    expect(changed).toMatchObject({
      waiting: { step: 'choose' },
      product: { maker: 'ほしぞら電機' },
    });
  });

  it('前の世代の読めなかった版が、後で読めるようになっても、黙って替えない', async () => {
    const library = await device.open(hanako);
    await add(library);
    const { id, product } = only(library);
    const [state] = server.products.values();
    const newer = await sealJson(hanako, id, 1, JSON.stringify({ format: 9, title: '炊飯器' }));
    server.rollBack(new Map([[id, { ...state, record: newer } as never]]));
    await library.sync();
    expect(only(library)).toMatchObject({ locked: 'unread', product });
    const record = JSON.stringify({ ...product, name: '別の名前' });
    await server.write(hanako, id, 2, record);
    await library.sync();
    expect(only(library)).toMatchObject({ product, waiting: { step: 'choose' } });
  });
});

describe('ほかのタブ', () => {
  it('変更が伝わり、開き直さなくても見える', async () => {
    const [left, right] = [await device.open(hanako), await device.open(hanako)];
    server.offline = true;
    await left.edit().save(input());
    await device.idle();
    expect(names(right)).toEqual(['ほしぞら炊飯器']);
    expect(right.state().unsent).toBe(1);
    server.offline = false;
    await flush(left);
    await device.idle();
    expect(only(right)).toMatchObject({ waiting: null, version: 1 });
  });
});

describe('端末に残った送信待ち', () => {
  it('ログアウトや端末の取り外しで控えを消しても、送信待ちは残り、同じ人が開くと続きから送る', async () => {
    const library = await device.open(hanako);
    await add(library, { name: '前からある製品' });
    server.offline = true;
    await library.edit().save(input({ name: '送っていない製品' }));
    await device.idle();
    library.close();
    device.remembered = [];
    await library.tidy();
    expect(device.store.held()).toEqual([]);
    const taro = await newAccount('taro');
    device.remembered = ['taro'];
    server.offline = false;
    const products = server.products;
    server.products = new Map();
    const theirs = await device.open(taro);
    expect(theirs.state()).toMatchObject({ entries: [], unsent: 0 });
    expect(server.sent).toHaveLength(1);
    expect(await theirs.unsent()).toMatchObject([{ accountId: 'hanako' }]);
    theirs.close();
    server.products = products;
    device.remembered = ['hanako'];
    const again = await device.open(hanako);
    expect(names(again)).toEqual(['前からある製品', '送っていない製品']);
    expect(again.state().unsent).toBe(0);
  });

  it('残っている鍵で書き出せる。違う鍵では中身が出ず、数だけを伝える', async () => {
    const library = await device.open(hanako);
    await add(library);
    server.offline = true;
    await edit(library, { model: 'HZ-200' });
    await device.idle();
    await edit(library, { maker: 'ほしぞら電機' });
    const expected = { name: 'ほしぞら炊飯器', model: 'HZ-200', maker: 'ほしぞら電機' };
    const mine = await exportedBy(library.exportOpened());
    expect(mine).toMatchObject({ count: 1, missing: 0 });
    expect(JSON.parse(mine.json)).toMatchObject({ products: [expected] });
    library.close();
    const left = await exportedBy(await library.exportLeft('hanako', hanako.vaults));
    expect(JSON.parse(left.json)).toMatchObject({ products: [expected] });
    const [vault] = hanako.vaults;
    const [stranger] = (await newAccount('taro')).vaults;
    if (!vault || !stranger) throw new Error('保管庫がない');
    const wrong = await exportedBy(
      await library.exportLeft('hanako', [{ ...stranger, id: vault.id }]),
    );
    expect(wrong).toMatchObject({ count: 0, missing: 1 });
    expect(wrong.json).not.toContain('炊飯器');
  });

  it('捨てると決めた分だけを消す。見せた後に書き換わったものは残す', async () => {
    const library = await device.open(hanako);
    server.offline = true;
    await library.edit().save(input({ name: '捨てる製品' }));
    await library.edit().save(input({ name: '後で直す製品' }));
    await device.idle();
    const [group] = await library.unsent();
    expect(group?.revisions).toHaveLength(2);
    await edit(
      library,
      { name: '直した製品' },
      library.state().entries.find(({ product }) => product.name === '後で直す製品'),
    );
    await library.discardLeft('hanako', group?.revisions ?? []);
    expect(device.store.pending()).toHaveLength(1);
    expect(names(await device.open(hanako))).toEqual(['直した製品']);
  });

  /** まだ 1 度も送り始めていない変更を、1 件残す */
  async function waitingOne() {
    const library = await device.open(hanako);
    // 新しい鍵が届くまで、書けていないと分かっているので、送り始めていない形に戻る
    server.fail('put', 'vault-key-changed');
    await library.edit().save(input({ name: '捨てる製品' }));
    await device.idle();
    expect(device.store.pending()).toMatchObject([{ started: null }]);
    return { library, seen: library.openedRevisions() };
  }

  /** つながったが、送ったものの応答が届かない */
  async function startSending(library: Library) {
    server.fail('put');
    await library.sync();
    await device.idle();
    expect(device.store.pending()).toMatchObject([{ started: { generation: 1 } }]);
  }

  it('捨てるかを確かめている間に送り始めても、見せた分は消す', async () => {
    const { library, seen } = await waitingOne();
    const { revisions } = await exportedBy(library.exportOpened());
    const [group] = await library.unsent();
    await startSending(library);
    // 書き出した後に送り始めても、書き出したことは変わらない
    expect(library.openedRevisions()).toEqual(revisions);
    expect(group?.revisions).toEqual(seen);
    library.close();
    await library.discardLeft('hanako', seen);
    expect(device.store.pending()).toEqual([]);
  });

  it('送り始めた後に、ほかのタブで直した分は残す', async () => {
    const { library, seen } = await waitingOne();
    await startSending(library);
    server.offline = true;
    const elsewhere = await device.open(hanako);
    await edit(elsewhere, { name: '後で直した製品' });
    await device.idle();
    library.close();
    await library.discardLeft('hanako', seen);
    expect(names(await device.open(hanako))).toEqual(['後で直した製品']);
  });

  it.each<[string, () => void]>([
    [
      '送れずに「次」だけになっても',
      () => {
        server.fail('put', 'vault-key-changed');
      },
    ],
    [
      '世代が変わって、選んでもらう形になっても',
      () => {
        server.rollBack(new Map());
      },
    ],
  ])('捨てるかを確かめている間に、%s、見せた分は消す', async (_name, happen) => {
    const { library } = await waitingOne();
    await startSending(library);
    server.offline = true;
    await edit(library, { name: '次の製品' });
    await device.idle();
    const seen = library.openedRevisions();
    server.offline = false;
    happen();
    await library.sync();
    await device.idle();
    expect(device.store.pending()).toMatchObject([{ started: null, next: null }]);
    expect(library.openedRevisions()).toEqual(seen);
    await library.discardLeft('hanako', seen);
    expect(device.store.pending()).toEqual([]);
  });

  it('送り始めた後に、何も変えずに保存し直しても、見せた分は消す', async () => {
    const { library, seen } = await waitingOne();
    await startSending(library);
    server.offline = true;
    await edit(library, {});
    await device.idle();
    await library.discardLeft('hanako', seen);
    expect(device.store.pending()).toEqual([]);
  });

  it('自動でまとめて中身が変わったものは、見せた中身と違うので残す', async () => {
    const { first, second } = await overlap(
      (library) => edit(library, { model: 'HZ-200' }),
      () => Promise.resolve(),
    );
    server.fail('put', 'vault-key-changed');
    await edit(first, { model: 'HZ-300' });
    await device.idle();
    const seen = first.openedRevisions();
    await second.sync();
    await edit(second, { maker: 'ほしぞら電機' });
    await flush(second);
    // 受け取ってまとめるが、送ったものは届かない
    server.fail('put');
    await first.sync();
    await device.idle();
    expect(only(first).product).toMatchObject({ model: 'HZ-300', maker: 'ほしぞら電機' });
    await first.discardLeft('hanako', seen);
    expect(device.store.pending()).toHaveLength(1);
  });

  it('送り始めた分と、その次の両方を見せていれば、先の分が書けた後でも、次を消す', async () => {
    const { library } = await waitingOne();
    await startSending(library);
    server.offline = true;
    await edit(library, { name: '次の製品' });
    await device.idle();
    const seen = library.openedRevisions();
    // 見せた後に、何も変えずに保存し直しても同じ
    await edit(library, {});
    await device.idle();
    server.offline = false;
    // 先の分は書けて、次は届かない
    let puts = 0;
    server.before = (method) => {
      if (method === 'put' && ++puts === 2) throw new LibraryError('unreachable');
    };
    await library.sync();
    await device.idle();
    expect(device.store.pending()).toMatchObject([{ base: { version: 1 }, next: null }]);
    await library.discardLeft('hanako', seen);
    expect(device.store.pending()).toEqual([]);
  });
});
