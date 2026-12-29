// 呼び名・購入価格・メモ・手放した日が、どの道を通っても消えないこと。製品は架空のもの
import { type CalendarDate, editedByAgent, type Product } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type DisposalInput,
  disposalMistake,
  toDisposal,
} from '../src/contexts/library/application/entry-input.ts';
import { withDisposal } from '../src/contexts/library/application/outbox.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
  text,
} from './support/library.ts';

const DISPOSED_ON = '2026-12-27' as CalendarDate;
const ENTERED = {
  nickname: '寝室のエアコン',
  price: '¥１２，８００',
  note: 'リモコンは引き出し\n<img src=x onerror=alert(1)>',
};
const WRITTEN = { ...ENTERED, price: 12_800 };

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

function edit(library: Library, part: Parameters<typeof input>[0]) {
  const editor = library.edit(only(library).id);
  return editor.save({ ...toInput(editor.start), ...part });
}

async function add(library: Library, part = {}): Promise<void> {
  expect(await library.edit().save(input(part))).toMatchObject({ status: 'saved' });
  await flush(library);
}

it('オフラインで入れて手放しても、書き出しにも、もう 1 台にも、そのまま伝わる', async () => {
  const first = await device.open(hanako);
  await add(first);
  server.offline = true;
  expect(await edit(first, ENTERED)).toMatchObject({ status: 'saved' });
  expect(await first.dispose(only(first), DISPOSED_ON)).toBeNull();
  const again = await device.open(hanako);
  expect(only(again).product).toMatchObject({ ...WRITTEN, disposedOn: DISPOSED_ON });
  const exported = JSON.parse((await exportedBy(again.exportOpened())).json) as {
    products: object[];
  };
  expect(exported.products).toMatchObject([{ ...WRITTEN, disposedOn: DISPOSED_ON }]);

  server.offline = false;
  await flush(again);
  const second = await other.open(hanako);
  expect(only(second).product).toMatchObject({ ...WRITTEN, disposedOn: DISPOSED_ON });

  // 端末にもサーバーにも、平文で残さない
  const sealed = [
    ...server.sent.map(({ record }) => record),
    ...device.store.held().flatMap(({ copy }) => copy?.state.record ?? []),
  ];
  expect(sealed.length).toBeGreaterThan(1);
  for (const record of sealed) {
    expect(text(record)).not.toMatch(/寝室|リモコン|12800|disposedOn|nickname/);
  }

  // 一覧に戻すと、手放した日だけが消える
  expect(await second.dispose(only(second), null)).toBeNull();
  await flush(second);
  await again.sync();
  expect(only(again).product).toMatchObject(WRITTEN);
  expect(only(again).product).not.toHaveProperty('disposedOn');
});

it('30 日を過ぎても、手放したものは消えない', async () => {
  const library = await device.open(hanako);
  await add(library, ENTERED);
  await library.dispose(only(library), DISPOSED_ON);
  await flush(library);
  expect([...server.products.values()]).toMatchObject([{ deletedAt: null }]);
  server.time += 400 * 24 * 60 * 60_000;
  expect(only(await other.open(hanako))).toMatchObject({
    deletedAt: null,
    product: { ...WRITTEN, disposedOn: DISPOSED_ON },
  });
});

it('消してから戻しても、手放した日を覚えている', async () => {
  const library = await device.open(hanako);
  await add(library, ENTERED);
  await library.dispose(only(library), DISPOSED_ON);
  await flush(library);
  const before = only(library);
  await library.remove(before);
  await flush(library);
  // 見ている間に消えていたものは、手放したことにしない
  expect(await library.dispose(before, null)).toBe('changed');
  await library.restore(only(library));
  await flush(library);
  expect(only(library).product).toMatchObject({ ...WRITTEN, disposedOn: DISPOSED_ON });
});

describe('手放した記録', () => {
  const disposal = { how: 'sold', amount: 5000, to: '架空のリサイクル店' };

  it('日と一緒に入り、もう 1 台に届き、取り消すとどちらも消える', async () => {
    const library = await device.open(hanako);
    await add(library, ENTERED);
    expect(await library.dispose(only(library), DISPOSED_ON, disposal)).toBeNull();
    await flush(library);
    const second = await other.open(hanako);
    expect(only(second).product).toMatchObject({ disposedOn: DISPOSED_ON, disposal });

    expect(await second.dispose(only(second), null)).toBeNull();
    expect(only(second).product).toMatchObject(WRITTEN);
    expect(Object.keys(only(second).product)).not.toContain('disposal');
    expect(Object.keys(only(second).product)).not.toContain('disposedOn');
  });

  it('入れ直したら、前の金額や相手を残さない', async () => {
    const library = await device.open(hanako);
    await add(library);
    await library.dispose(only(library), DISPOSED_ON, disposal);
    await library.dispose(only(library), DISPOSED_ON, { how: 'given' });
    expect(only(library).product.disposal).toEqual({ how: 'given' });
    await library.dispose(only(library), DISPOSED_ON);
    expect(only(library).product).not.toHaveProperty('disposal');
  });

  it('人は、手放せない', async () => {
    const library = await device.open(hanako);
    await add(library, { kind: 'person' });
    expect(await library.dispose(only(library), DISPOSED_ON)).toBe('invalid');
    expect(only(library).product).not.toHaveProperty('disposedOn');
  });

  it('契約は、解約した日とメモが入り、もう 1 台に届き、取り消すとどちらも消える', async () => {
    const library = await device.open(hanako);
    await add(library, { kind: 'contract' });
    const note = '架空の回線へ乗り換え';
    expect(await library.dispose(only(library), DISPOSED_ON, { note })).toBeNull();
    await flush(library);
    const second = await other.open(hanako);
    expect(only(second).product).toMatchObject({ disposedOn: DISPOSED_ON, disposal: { note } });
    expect(await second.dispose(only(second), null)).toBeNull();
    expect(only(second).product).not.toHaveProperty('disposal');
    expect(only(second).product).not.toHaveProperty('disposedOn');
  });

  it('エージェントが付けた解約を人が戻すと、確かめる印も外れる', () => {
    const base = {
      ...{ format: 1, kind: 'contract', name: '架空の回線' },
      ...{ warranties: [], documents: [], editedAt: 1 },
    } as Product;
    const ended = { ...base, disposedOn: DISPOSED_ON, disposal: { note: '乗り換え' }, name: '別' };
    const marked = editedByAgent(base, ended, '手伝い', 2);
    expect(marked.agent?.unchecked).toEqual(['name', 'disposedOn', 'disposal']);
    expect(withDisposal(marked, null, 3).agent?.unchecked).toEqual(['name']);
  });

  it('日だけが必ず要る。先の日と、読めない金額は断る', () => {
    const blank: DisposalInput = {
      ...{ disposedOn: DISPOSED_ON, how: '', amount: '', to: '', note: '' },
    };
    const mistake = (part: Partial<DisposalInput>) =>
      disposalMistake({ ...blank, ...part }, DISPOSED_ON);
    expect(mistake({})).toBeNull();
    expect(toDisposal(blank)).toEqual({});
    expect(mistake({ disposedOn: '' })).toBe('disposedOn');
    expect(mistake({ disposedOn: '2026-12-28' })).toBe('disposedOn');
    expect(mistake({ amount: '5千円' })).toBe('amount');
    expect(mistake({ to: 'あ'.repeat(101) })).toBe('to');
    expect(mistake({ note: 'あ'.repeat(200) })).toBeNull();
    expect(mistake({ note: 'あ'.repeat(201) })).toBe('note');
    expect(toDisposal({ ...blank, note: ' 高いので ' })).toEqual({ note: '高いので' });
    expect(toDisposal({ ...blank, how: 'given', amount: '０', to: ' 友だち ' })).toEqual({
      ...{ how: 'given', amount: 0, to: '友だち' },
    });
  });
});

describe('変更の重なり', () => {
  async function overlap(
    mine: (library: Library) => Promise<unknown>,
    theirs: (library: Library) => Promise<unknown>,
  ) {
    const first = await device.open(hanako);
    await add(first);
    const second = await other.open(hanako);
    server.offline = true;
    await mine(first);
    await device.idle();
    server.offline = false;
    await theirs(second);
    await flush(second);
    await flush(first);
    await second.sync();
    return { first, second };
  }

  it.each([true, false])('片方が手放し、もう片方が直したら、両方を残す: %s', async (disposes) => {
    const dispose = (library: Library) => library.dispose(only(library), DISPOSED_ON);
    const change = (library: Library) => edit(library, ENTERED);
    const { first, second } = await overlap(
      disposes ? dispose : change,
      disposes ? change : dispose,
    );
    for (const library of [first, second]) {
      expect(only(library)).toMatchObject({
        waiting: null,
        product: { ...WRITTEN, disposedOn: DISPOSED_ON },
      });
    }
  });

  it('同じ項目を別の値にしたら、選んだほうを残す', async () => {
    const { first } = await overlap(
      (library) => edit(library, ENTERED),
      (library) => edit(library, { nickname: '居間のエアコン', price: '0', note: '別のメモ' }),
    );
    const { id, waiting } = only(first);
    if (waiting?.step !== 'choose') throw new Error('重なっていない');
    expect(waiting.conflicts.map(({ key }) => key)).toEqual(['nickname', 'price', 'note']);
    const choices = { nickname: 'mine', price: 'theirs', note: 'mine' } as const;
    expect(await first.choose(id, waiting.seen, choices)).toBeNull();
    await flush(first);
    expect(only(await other.open(hanako)).product).toMatchObject({ ...WRITTEN, price: 0 });
  });
});

describe('これらの項目を知らない、前の版の画面', () => {
  /** 前の版の「編集」と同じ書き方。知っている項目だけを入れ直し、ほかは写す */
  const editByPrevious = (json: string, name: string, editedAt: number): string => {
    const { maker, model, purchasedOn, ...rest } = JSON.parse(json) as Product;
    return JSON.stringify({ ...rest, name, maker, model, purchasedOn, editedAt });
  };

  it('前の版が直した記録を受け取って、また直しても、何も消えない', async () => {
    const library = await device.open(hanako);
    await add(library, { ...ENTERED, maker: 'ほしぞら電機' });
    await library.dispose(only(library), DISPOSED_ON);
    await flush(library);
    const { id, version, product } = only(library);

    server.offline = true;
    await edit(library, { note: '直したメモ' });
    await device.idle();
    server.offline = false;
    const json = editByPrevious(JSON.stringify(product), '前の版が直した名前', 5);
    await server.write(hanako, id, version + 1, json);
    await flush(library);
    expect(only(library)).toMatchObject({
      waiting: null,
      product: {
        ...WRITTEN,
        name: '前の版が直した名前',
        maker: 'ほしぞら電機',
        note: '直したメモ',
        disposedOn: DISPOSED_ON,
      },
    });
  });

  it('項目がない前の版の記録も読めて、足せる', async () => {
    const id = crypto.randomUUID();
    const old = { format: 1, name: '古い記録', warranties: [], documents: [], editedAt: 1 };
    await server.write(hanako, id, 1, JSON.stringify(old));
    const library = await device.open(hanako);
    expect(only(library)).toMatchObject({ locked: null, product: old });
    await edit(library, ENTERED);
    await flush(library);
    expect(only(await other.open(hanako)).product).toMatchObject({
      ...old,
      ...WRITTEN,
      editedAt: expect.any(Number) as number,
    });
  });
});

describe('一覧の並び', () => {
  it('覚えた端末にだけ残し、サーバーには送らない。ログアウトで消える', async () => {
    const library = await device.open(hanako);
    expect(library.state().order).toBe('deadline');
    library.prefer({ order: 'purchase' });
    expect(library.state().order).toBe('purchase');
    await add(library);
    expect((await device.open(hanako)).state().order).toBe('purchase');
    expect((await other.open(hanako)).state().order).toBe('deadline');
    expect(JSON.stringify(server.sent)).not.toContain('purchase');

    // 鍵を閉じただけなら残り、ログアウトしたら消える
    library.close();
    await library.tidy();
    expect((await device.open(hanako)).state().order).toBe('purchase');
    device.remembered = [];
    await library.tidy();
    // ほかのタブが遅れて選んでも、書き戻さない
    await device.store.keepPreferences('hanako', { order: 'purchase' });
    device.remembered = ['hanako'];
    expect((await device.open(hanako)).state().order).toBe('deadline');
  });

  it('覚えない端末には残さない。残せなくても使える', async () => {
    const unremembered = { ...hanako, remembered: false };
    const library = await device.open(unremembered);
    library.prefer({ order: 'purchase' });
    expect(library.state().order).toBe('purchase');
    expect((await device.open(unremembered)).state().order).toBe('deadline');

    const second = await other.open(hanako);
    other.store.broken = true;
    second.prefer({ order: 'purchase' });
    await other.idle();
    expect(second.state().order).toBe('purchase');
  });
});
