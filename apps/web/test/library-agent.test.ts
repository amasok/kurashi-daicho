// エージェントが足した製品を、確かめる・直す・ほかの編集とまとめる。製品とエージェントの名前は架空のもの
import {
  addedByAgent,
  deletedByAgent,
  deleterOf,
  editedByAgent,
  linksOf,
  type Product,
  uncheckedItems,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import { withDeletion } from '../src/contexts/library/application/outbox.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { agentDeed, agentName, uncheckedText } from '../src/contexts/library/ui/messages.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  newAccount,
  only,
} from './support/library.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const [W1, W2, L1] = ['a1', 'a2', 'b1'].map((end) => ID.replace(/..$/, end)) as [
  string,
  string,
  string,
];
const AT = 1_799_000_000_000;
const KETTLE: Product = {
  ...addedByAgent(
    {
      format: 1,
      name: '架空のケトル',
      model: 'KT-1',
      warranties: [
        { id: W1, type: 'maker', months: 12 },
        { id: W2, type: 'extended', months: 60 },
      ],
      documents: [],
      links: [{ id: L1, type: 'receipt', name: '控え', url: 'https://example.com/r' }],
      editedAt: AT,
    },
    '架空のお手伝いさん',
    AT,
  ),
  manual: { status: 'not-found' },
};
const ALL = ['name', 'model', `warranty:${W1}`, `warranty:${W2}`, `link:${L1}`];

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;
let other: FakeDevice;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  other = new FakeDevice(server, ['hanako']);
  await server.write(hanako, ID, 1, JSON.stringify(KETTLE));
});

const unchecked = (library: Library) => uncheckedItems(only(library).product);
async function edit(library: Library, part: object) {
  const editor = library.edit(ID);
  return editor.save({ ...toInput(editor.start), ...part });
}

describe('確かめる', () => {
  it('「合っています」で印を外し、だれが登録したかは残す。もう 1 台にも伝わる', async () => {
    const library = await device.open(hanako);
    expect(unchecked(library)).toEqual(ALL);
    expect(await library.confirm(only(library))).toBeNull();
    await flush(library);
    const second = await other.open(hanako);
    expect(only(second).product).toEqual({
      ...KETTLE,
      editedAt: server.time,
      agent: { ...KETTLE.agent, unchecked: [] },
    });
  });

  it('オフラインでも確かめられる', async () => {
    const library = await device.open(hanako);
    server.offline = true;
    expect(await library.confirm(only(library))).toBeNull();
    expect(unchecked(library)).toEqual([]);
    server.offline = false;
    await flush(library);
    expect(unchecked(await other.open(hanako))).toEqual([]);
  });

  it('見せていた内容が変わっていたら、確かめたことにしない', async () => {
    const library = await device.open(hanako);
    const seen = only(library);
    await server.write(hanako, ID, 2, JSON.stringify({ ...KETTLE, model: 'KT-9' }));
    await library.sync({ fresh: true });
    expect(await library.confirm(seen)).toBe('changed');
    expect(unchecked(library)).toEqual(ALL);
  });

  it('人が編集して保存したら、直していない項目も確かめたことにする', async () => {
    const library = await device.open(hanako);
    expect(await edit(library, { note: 'メモ' })).toMatchObject({ status: 'saved' });
    expect(only(library).product).toMatchObject({
      note: 'メモ',
      agent: { action: 'added', unchecked: [] },
      manual: { status: 'not-found' },
    });
  });

  it('何も変えずに保存しても、確かめたことになって、送られる', async () => {
    const library = await device.open(hanako);
    await edit(library, {});
    await flush(library);
    expect(unchecked(await other.open(hanako))).toEqual([]);
  });

  it('リンクだけを直したら、そのリンクだけを確かめたことにする', async () => {
    const library = await device.open(hanako);
    const [link] = linksOf(only(library).product);
    if (!link) throw new Error('リンクがない');
    expect(await library.editLink(ID, link, { ...link, name: 'レシート' })).toBeNull();
    expect(unchecked(library)).toEqual(ALL.filter((key) => key !== `link:${L1}`));
  });

  it('説明書のリンクを貼ったら、説明書待ちの理由を消す', async () => {
    const library = await device.open(hanako);
    const link = { type: 'manual', name: '説明書', url: 'https://example.com/m' } as const;
    expect(await library.addLink(ID, link)).toBeNull();
    expect(only(library).product).not.toHaveProperty('manual');
  });
});

describe('重なり', () => {
  /** エージェントが、版 1 の内容を直した */
  const byAgent = (part: Partial<Product>, keys: string[], from: Product = KETTLE) =>
    server.write(
      hanako,
      ID,
      2,
      JSON.stringify({
        ...from,
        ...part,
        editedAt: AT + 1,
        agent: { ...KETTLE.agent, at: AT + 1, action: 'edited', unchecked: keys },
      }),
    );

  it('オフラインの編集と重なっても、どちらも消えず、確かめた項目は「まだ」に戻らない', async () => {
    const library = await device.open(hanako);
    server.offline = true;
    await edit(library, { nickname: '台所' });
    await byAgent({ price: 5000 }, [...ALL, 'price']);
    server.offline = false;
    await flush(library);
    const { product, waiting } = only(library);
    expect(waiting).toBeNull();
    expect(product).toMatchObject({ nickname: '台所', price: 5000, name: '架空のケトル' });
    // 人が見ていない、新しい値だけが残る
    expect(unchecked(library)).toEqual(['price']);
    expect(only(await other.open(hanako)).product).toEqual(product);
  });

  it.each([
    ['mine', 'KT-2'],
    ['theirs', 'KT-3'],
  ] as const)(
    '同じ項目なら選んでもらい、選んだ値 (%s) は確かめたことにする',
    async (side, model) => {
      const library = await device.open(hanako);
      server.offline = true;
      await edit(library, { model: 'KT-2' });
      await byAgent({ model: 'KT-3' }, ALL);
      server.offline = false;
      await flush(library);
      const { waiting } = only(library);
      if (waiting?.step !== 'choose') throw new Error('重なっていない');
      expect(waiting.conflicts.map(({ key }) => key)).toEqual(['model']);
      // 画面は、この印から相手の名前を出す
      expect(uncheckedItems(waiting.theirs)).toContain('model');
      expect(await library.choose(ID, waiting.seen, { model: side })).toBeNull();
      await flush(library);
      expect(only(library).product.model).toBe(model);
      expect(unchecked(library)).toEqual([]);
    },
  );

  it('別々に確かめても、重なりにならない', async () => {
    const [first, second] = [await device.open(hanako), await other.open(hanako)];
    server.offline = true;
    expect(await first.confirm(only(first))).toBeNull();
    server.offline = false;
    expect(await second.confirm(only(second))).toBeNull();
    await flush(second);
    await flush(first);
    expect(only(first)).toMatchObject({ waiting: null, product: { agent: { unchecked: [] } } });
  });
});

describe('エージェントが直す・消す', () => {
  const name = '架空のお手伝いさん';
  const write = (version: number, product: Product) =>
    server.write(hanako, ID, version, JSON.stringify(product));

  it('直した項目と、空にした項目・消した保証を分けて伝える', () => {
    const checked = { ...KETTLE, agent: undefined } as unknown as Product;
    const { model, links, ...rest } = checked;
    expect([model, links]).toHaveLength(2);
    const after = { ...rest, name: '別の名前', warranties: checked.warranties.slice(1) } as Product;
    const edited = editedByAgent(checked, after, name, AT + 1);
    expect(uncheckedText(edited)).toBe(
      '製品の名前、型番（空にした）、消した保証 1 つ、外したリンク 1 つ',
    );
    expect(edited.agent && agentDeed(edited.agent)).toBe(`${name} が直した`);
    expect(KETTLE.agent && agentDeed(KETTLE.agent)).toBe(`${name} が登録`);
  });

  it('オフラインで直した製品をエージェントが消していたら、選んでもらい、残せば戻る', async () => {
    const library = await device.open(hanako);
    server.offline = true;
    await edit(library, { nickname: '台所' });
    await write(2, deletedByAgent(KETTLE, name, AT + 5));
    server.offline = false;
    await flush(library);
    const { waiting } = only(library);
    if (waiting?.step !== 'choose') throw new Error('重なっていない');
    expect(waiting.conflicts).toEqual([{ key: 'deletion', item: 'deletion', deletedBy: 'theirs' }]);
    expect(deleterOf(waiting.theirs)?.name).toBe(name);
    expect(await library.choose(ID, waiting.seen, { deletion: 'mine' })).toBeNull();
    await flush(library);
    const { product } = only(await other.open(hanako));
    expect(product).toMatchObject({ nickname: '台所', agent: { action: 'added', unchecked: [] } });
    expect(product.deletedAt).toBeUndefined();
  });

  it('エージェントが消したものは「消したもの」に入り、戻すと、だれが消したかは残らない', async () => {
    await write(2, deletedByAgent(KETTLE, name, AT + 5));
    const library = await device.open(hanako);
    expect(deleterOf(only(library).product)?.name).toBe(name);
    expect(await library.restore(only(library))).toBeNull();
    expect(deleterOf(only(library).product)).toBeUndefined();
    // まだ確かめていない項目は、戻しても残る
    expect(unchecked(library)).toEqual(ALL);
  });
});

describe('版の違う画面', () => {
  it('前の画面は、知らない項目を落とさずに書くので、印も説明書の状態も残る', async () => {
    const library = await device.open(hanako);
    // 前の画面が書くもの: 直した項目だけが変わり、ほかはそのまま
    await server.write(hanako, ID, 2, JSON.stringify({ ...KETTLE, note: '前の画面のメモ' }));
    await library.sync({ fresh: true });
    expect(only(library).product).toEqual({ ...KETTLE, note: '前の画面のメモ' });
  });

  it('この画面も、後の版が足す項目と状態を落とさない', async () => {
    const later = {
      ...KETTLE,
      later: { any: 1 },
      manual: { status: 'waiting', url: 'https://example.com/m' },
      agent: { ...KETTLE.agent, later: true, unchecked: [...ALL, 'later'] },
    };
    await server.write(hanako, ID, 2, JSON.stringify(later));
    const library = await device.open(hanako);
    expect(uncheckedText(only(library).product)).toBe('製品の名前、型番、保証 2 つ、リンク 1 つ');
    await edit(library, { nickname: '台所' });
    expect(only(library).product).toMatchObject({
      later: { any: 1 },
      manual: later.manual,
      agent: { later: true, unchecked: [] },
    });
  });
});

it('エージェントの名前は、1 行にして出す', () => {
  const agent = {
    name: '架空\n確かめ\u202Eました',
    at: AT,
    action: 'added',
    unchecked: [],
  } as const;
  expect(agentName(agent)).not.toMatch(/[\n\u202E]/);
  expect(uncheckedText({ ...KETTLE, agent: { ...agent, unchecked: ['later'] } })).toBe(
    'ほかの項目',
  );
});

it('書き出しに、印も説明書の状態も入る', async () => {
  const library = await device.open(hanako);
  const { json } = await exportedBy(library.exportAll());
  const { products } = JSON.parse(json) as { products: object[] };
  expect(products).toMatchObject([{ agent: KETTLE.agent, manual: KETTLE.manual }]);
});

it('エージェントが消したものを戻すと、消したときの印だけが外れ、確かめていない項目と登録の印は残る', () => {
  const product: Product = {
    ...{ format: 1, name: '架空のケトル', warranties: [], documents: [], editedAt: 1 },
  };
  const restored = (before: Product, name: string) =>
    withDeletion(deletedByAgent(before, name, AT), null);
  // 消す前と同じ大きさになるので、上限に近い記録も戻せる
  expect(restored(product, '架空の助手')).toEqual(product);
  const added = addedByAgent(product, '架空の助手', 1);
  expect(restored(added, '架空の助手').agent).toMatchObject({ action: 'added' });
  expect(uncheckedItems(restored(added, '別の助手'))).toEqual(['name']);
});
