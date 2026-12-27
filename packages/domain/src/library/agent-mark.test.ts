import { describe, expect, it } from 'vitest';
import { addedByAgent, markChecked, uncheckedItems } from './agent-mark.ts';
import { addDocument, removeDocument } from './documents.ts';
import { addLink, removeLink, replaceLink } from './links.ts';
import { mergeProducts, type Side } from './merge.ts';
import { type AgentMark, parseProduct, type Product } from './product.ts';
import { document, id, product, warranty, without } from './test-support.ts';

const NAME = '架空のお手伝いさん';
const link = { id: id(41), type: 'other', name: '控え', url: 'https://example.com/a' } as const;
const added = addedByAgent({ ...product, documents: [], links: [link] }, NAME, 3000);
const agent = (unchecked: string[], change: Partial<AgentMark> = {}): AgentMark => ({
  name: NAME,
  at: 3000,
  action: 'added',
  unchecked,
  ...change,
});
const statusOf = (change: object) => parseProduct(JSON.stringify({ ...product, ...change })).status;

describe('印', () => {
  it('エージェントが足すと、入れた項目のすべてに付く。保証とリンクは ID ごと', () => {
    expect(added.agent).toEqual(
      agent([
        'name',
        'maker',
        'model',
        'purchasedOn',
        `warranty:${warranty.id}`,
        `link:${link.id}`,
      ]),
    );
    expect(added.editedAt).toBe(3000);
  });

  it('確かめると並びだけを空にし、だれがいつ登録したかと、知らない項目は残す', () => {
    const later = { ...added, agent: { ...agent(['name']), future: 1 } } as Product;
    expect(markChecked(later).agent).toEqual({ ...agent([]), future: 1 });
    expect(markChecked(product)).toBe(product);
    expect(uncheckedItems(product)).toEqual([]);
  });

  it('リンクを直すか外すと、そのリンクだけを確かめたことにする', () => {
    const rest = uncheckedItems(added).filter((key) => key !== `link:${link.id}`);
    expect(uncheckedItems(replaceLink(added, { ...link, name: '新しい名前' }, 4000))).toEqual(rest);
    expect(uncheckedItems(removeLink(added, link.id, 4000))).toEqual(rest);
    expect(uncheckedItems(addLink(added, { ...link, id: id(42) }, 4000))).toEqual([
      ...rest,
      `link:${link.id}`,
    ]);
  });

  it('format は 1 のまま読める。後の段階の状態・名前・項目も読む', () => {
    expect(statusOf({ agent: agent([]), manual: { status: 'not-found' } })).toBe('editable');
    expect(statusOf({ agent: agent(['future:1'], { action: 'edited' }) })).toBe('editable');
    expect(statusOf({ manual: { status: 'found', url: 'https://example.com/', id: id(1) } })).toBe(
      'editable',
    );
  });

  it.each([
    { agent: null },
    { agent: { ...agent([]), name: '' } },
    { agent: { ...agent([]), name: 'あ'.repeat(41) } },
    { agent: { ...agent([]), action: 'removed' } },
    { agent: { ...agent([]), at: -1 } },
    { agent: { ...agent([]), unchecked: 'name' } },
    { agent: agent(['name', 'name']) },
    { agent: { ...agent([]), unchecked: [1] } },
    { manual: 'not-found' },
    { manual: {} },
  ])('形の合わないものは読まない: %j', (change) => {
    expect(statusOf(change)).toBe('invalid');
  });
});

describe('説明書の状態', () => {
  const waiting: Product = { ...product, documents: [], manual: { status: 'not-found' } };
  const receipt = { ...document, id: id(22), type: 'receipt' } as const;

  it('説明書の書類かリンクが付いたら消す。ほかの書類では消えない', () => {
    expect(addDocument(waiting, document, 1)).not.toHaveProperty('manual');
    expect(addLink(waiting, { ...link, type: 'manual' }, 1)).not.toHaveProperty('manual');
    expect(addDocument(waiting, receipt, 1).manual).toEqual(waiting.manual);
    expect(addLink(waiting, link, 1).manual).toEqual(waiting.manual);
    expect(removeDocument(addDocument(waiting, receipt, 1), receipt.id, 2).manual).toEqual(
      waiting.manual,
    );
  });

  it('両方で変わっていたら、聞かずに相手に合わせる', () => {
    const merge = (mine: Product, theirs: Product) =>
      mergeProducts({ base: waiting, mine, theirs });
    const mine = { ...waiting, manual: { status: 'failed' } };
    const theirs = { ...waiting, manual: { status: 'found' } };
    expect(merge(mine, theirs)).toEqual({ status: 'merged', product: theirs });
    expect(merge(mine, waiting)).toEqual({ status: 'merged', product: mine });
    // 片方が説明書を付けていれば、状態はもう要らない
    const result = merge(addDocument(waiting, document, 1), theirs);
    expect(result).toEqual({
      status: 'merged',
      product: { ...without(waiting, 'manual'), documents: [document] },
    });
  });
});

describe('重なったときの印', () => {
  const base = { ...product, agent: agent(['name', 'model']) };
  const checked = markChecked(base);
  const uncheckedOf = (
    mine: Product,
    theirs: Product,
    { from = base, choices = {} }: { from?: Product | null; choices?: Record<string, Side> } = {},
  ) => {
    const result = mergeProducts({ base: from, mine, theirs }, choices);
    return result.status === 'merged' ? uncheckedItems(result.product) : result.status;
  };
  /** エージェントが後から書いたもの */
  const written = (change: Partial<Product>, unchecked: string[]): Product => ({
    ...base,
    ...change,
    editedAt: 5000,
    agent: agent(unchecked, { at: 5000, action: 'edited' }),
  });

  it('どちらの向きでも、確かめた項目は「まだ」に戻らない', () => {
    expect(uncheckedOf(checked, { ...base, note: 'メモ' })).toEqual([]);
    expect(uncheckedOf({ ...base, note: 'メモ' }, checked)).toEqual([]);
  });

  it('エージェントがほかの項目を足しても、確かめた項目は戻らず、足した項目だけが残る', () => {
    const theirs = written({ price: 100 }, ['name', 'model', 'price']);
    expect(uncheckedOf(checked, theirs)).toEqual(['price']);
    expect(uncheckedOf(theirs, checked)).toEqual(['price']);
  });

  it('確かめた後に、エージェントが別の値を入れた項目は、また「まだ」になる', () => {
    const theirs = written({ model: 'HZ-200' }, ['name', 'model']);
    expect(uncheckedOf(checked, theirs)).toEqual(['model']);
    // 確かめ終わっていたものを元にしても同じ
    expect(
      uncheckedOf(checked, written({ model: 'HZ-200' }, ['model']), { from: checked }),
    ).toEqual(['model']);
  });

  it('保証とリンクも、ID ごとに同じように扱う', () => {
    const other = { ...warranty, id: id(12), months: 24 };
    const [key, otherKey] = [`warranty:${warranty.id}`, `warranty:${other.id}`];
    const from = { ...product, agent: agent([key]) };
    const theirs = {
      ...from,
      warranties: [warranty, other],
      links: [link],
      agent: agent([key, otherKey, `link:${link.id}`], { at: 5000 }),
    };
    expect(uncheckedOf(markChecked(from), theirs, { from })).toEqual([otherKey, `link:${link.id}`]);
    const changed = { ...theirs, warranties: [{ ...warranty, months: 6 }] };
    expect(uncheckedOf(markChecked(from), { ...changed, agent: agent([key]) }, { from })).toEqual([
      key,
    ]);
  });

  it('同じ所を別の値にしていたら人に聞き、選んだ項目は、確かめたことにする', () => {
    const mine = { ...checked, model: 'HZ-300' };
    const theirs = written({ model: 'HZ-200' }, ['name', 'model']);
    expect(uncheckedOf(mine, theirs)).toBe('conflicted');
    expect(uncheckedOf(mine, theirs, { choices: { model: 'mine' } })).toEqual([]);
    expect(uncheckedOf(mine, theirs, { choices: { model: 'theirs' } })).toEqual([]);
  });

  it('元が分からないときも、同じ値を確かめてあれば「まだ」にしない', () => {
    expect(uncheckedOf(checked, base, { from: null })).toEqual([]);
    expect(uncheckedOf(base, base, { from: null })).toEqual(['name', 'model']);
  });

  it('どちらも確かめていなければ残り、知らない項目の印も落とさない', () => {
    expect(uncheckedOf({ ...base, note: 'メモ' }, base)).toEqual(['name', 'model']);
    const theirs = written({}, ['name', 'model', 'future']);
    expect(uncheckedOf(checked, theirs)).toEqual(['future']);
    expect(uncheckedOf(checked, theirs, { from: theirs })).toEqual([]);
  });

  it('名前と日時は、後から書いたほうにそろえる', () => {
    const theirs = written({}, []);
    for (const [mine, other] of [
      [checked, theirs],
      [theirs, checked],
    ] as const) {
      const result = mergeProducts({ base, mine, theirs: other });
      expect(result).toMatchObject({ product: { agent: { at: 5000, action: 'edited' } } });
    }
    // 片方だけにあるとき
    expect(uncheckedOf(product, base, { from: product })).toEqual([]);
  });
});
