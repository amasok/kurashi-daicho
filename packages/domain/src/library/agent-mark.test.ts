import { describe, expect, it } from 'vitest';
import { itemsToCheck } from './agent-before.ts';
import {
  addedByAgent,
  deletedByAgent,
  deleterOf,
  editedByAgent,
  editorOf,
  losesChecked,
  markChecked,
  markItemChecked,
  markSeen,
  uncheckedItems,
} from './agent-mark.ts';
import type { CalendarDate } from './calendar-date.ts';
import { addDocument, removeDocument } from './documents.ts';
import { addLink, removeLink, replaceLink } from './links.ts';
import { mergeProducts, type Side } from './merge.ts';
import { paidDividendId } from './paid-dividend.ts';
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

describe('エージェントが直す・消す', () => {
  const other = { ...warranty, id: id(12) };
  const from: Product = { ...product, warranties: [warranty, other], links: [link] };

  it('変えた項目だけに印が付く。足したもの、空にしたもの、消したものも入る', () => {
    const after: Product = {
      ...without(from, 'maker', 'links'),
      model: 'HZ-200',
      price: 100,
      warranties: [{ ...warranty, months: 24 }],
    };
    const edited = editedByAgent(from, after, NAME, 5000);
    expect(edited).toMatchObject({ model: 'HZ-200', editedAt: 5000 });
    expect(edited.agent).toMatchObject({ name: NAME, at: 5000, action: 'edited' });
    expect([...uncheckedItems(edited)].sort()).toEqual(
      [
        ...['maker', 'model', 'price'],
        ...[`warranty:${warranty.id}`, `warranty:${other.id}`, `link:${link.id}`],
      ].sort(),
    );
    expect(statusOf(edited)).toBe('editable');
  });

  it('前から残っている印と、印の中の知らない項目は失わない。同じ項目を 2 度並べない', () => {
    const before = {
      ...from,
      agent: { ...agent(['name', 'model', 'future:1'], { name: '別のもの' }), future: 1 },
    } as Product;
    expect(
      editedByAgent(before, { ...before, model: 'HZ-200', price: 1 }, NAME, 5000).agent,
    ).toEqual({
      ...agent(['name', 'model', 'future:1', 'price'], { at: 5000, action: 'edited' }),
      future: 1,
      before: { at: 5000, added: true, items: [{ key: 'price' }] },
    });
  });

  it('消しても中身と印は変えない。だれが消したかが分かり、戻すと分からなくなる', () => {
    const deleted = deletedByAgent(added, NAME, 5000);
    expect(deleted).toEqual({ ...added, deletedAt: 5000, agent: { ...added.agent, at: 5000 } });
    expect(deleterOf(deleted)?.name).toBe(NAME);
    expect(deleterOf(without(deleted, 'deletedAt'))).toBeUndefined();
    // 人が消し直したもの
    expect(deleterOf({ ...deleted, deletedAt: 6000 })).toBeUndefined();
    expect(deletedByAgent(product, NAME, 5000).agent).toEqual(
      agent([], { at: 5000, action: 'edited' }),
    );
  });

  it('最後に書いたのがエージェントかは、人が直すか確かめると変わる', () => {
    const edited = editedByAgent(from, { ...from, price: 1 }, NAME, 5000);
    expect(editorOf(edited)?.name).toBe(NAME);
    expect(editorOf({ ...edited, editedAt: 6000 })).toBeUndefined();
    expect(editorOf(product)).toBeUndefined();
  });

  it('空にした項目の印は、人が別の値を残したら外れ、空のままなら残る', () => {
    const theirs = editedByAgent(from, without(from, 'maker'), NAME, 5000);
    const merge = (mine: Product, choices = {}) =>
      mergeProducts({ base: from, mine, theirs }, choices);
    expect(merge({ ...from, note: 'メモ' })).toMatchObject({
      product: { note: 'メモ', agent: { unchecked: ['maker'] } },
    });
    const mine = { ...from, maker: '別の電機' };
    expect(merge(mine)).toMatchObject({ status: 'conflicted', conflicts: [{ key: 'maker' }] });
    expect(merge(mine, { maker: 'mine' })).toMatchObject({
      product: { maker: '別の電機', agent: { unchecked: [] } },
    });
  });

  it('エージェントが消した保証を人が直していたら、直したほうが残る', () => {
    const theirs = editedByAgent(from, { ...from, warranties: [other] }, NAME, 5000);
    const mine = { ...from, warranties: [{ ...warranty, months: 6 }, other] };
    const result = mergeProducts({ base: from, mine, theirs });
    expect(result).toMatchObject({ status: 'merged', product: { agent: { unchecked: [] } } });
    if (result.status !== 'merged') return;
    expect(result.product.warranties).toContainEqual({ ...warranty, months: 6 });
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

describe('確かめてもらうもの', () => {
  const on = '2026-12-25' as CalendarDate;
  const quoted = (price: number, unchecked?: string[]): Product => ({
    ...product,
    ...{ kind: 'asset', asset: { type: 'stock-jp' }, quotes: [{ on, price, checkedAt: 1 }] },
    ...(unchecked && { agent: agent(unchecked, { action: 'edited' }) }),
  });
  const [KEY, ASK] = [`quote:${on}`, `ask:quote:${on}`];

  it('前の版がためた値段と残高の印だけなら、確かめてもらわない。ほかの印は残る', () => {
    const kept = [KEY, 'quote:2026-12-24', 'balance:2026-12-24'];
    expect(itemsToCheck(quoted(1, kept))).toEqual([]);
    expect(itemsToCheck(quoted(1, [...kept, 'asset', 'future:1']))).toEqual(['asset', 'future:1']);
  });

  it('人が入れた値段を書き換えたら頼む。エージェントが入れたものなら頼まない', () => {
    expect(itemsToCheck(editedByAgent(quoted(1), quoted(2), NAME, 5))).toEqual([ASK]);
    expect(itemsToCheck(editedByAgent(quoted(1, [KEY]), quoted(2), NAME, 5))).toEqual([]);
  });

  it('確かめると、頼んだものだけを外し、見せていない値段の印は残す', () => {
    const marks = ['name', 'quote:2026-12-24', KEY, ASK];
    expect(uncheckedItems(markSeen(quoted(1, marks)))).toEqual(['quote:2026-12-24']);
    expect(uncheckedItems(markItemChecked(quoted(1, marks), KEY))).toEqual([
      ...['name', 'quote:2026-12-24'],
    ]);
  });

  it('前の版の画面で直して、いつもの印だけが外れても、頼まない', () => {
    expect(itemsToCheck(quoted(1, [ASK]))).toEqual([]);
  });

  it('いつもの更新で書いた項目には付けない。前からある印は外さない', () => {
    const [before, after] = [quoted(1), { ...quoted(1), note: '新しい' }];
    expect(uncheckedItems(editedByAgent(before, after, NAME, 5, undefined, [], ['note']))).toEqual(
      [],
    );
    const marked = quoted(1, ['note']);
    expect(
      uncheckedItems(
        editedByAgent(marked, { ...marked, note: 'x' }, NAME, 5, undefined, [], ['note']),
      ),
    ).toEqual(['note']);
  });

  it('片方が値段を直したら、もう片方の頼む印は残らない', () => {
    const base = quoted(1, [KEY, ASK]);
    const fixed = markItemChecked({ ...quoted(3), agent: base.agent } as Product, KEY);
    const mine = { ...fixed, quotes: [{ on, price: 3, checkedAt: 9 }], editedAt: 9 };
    const merged = mergeProducts({ base, mine, theirs: { ...base, note: 'x' } });
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(uncheckedItems(merged.product)).toEqual([]);
  });

  it('資産の更新で入れたままの配当は押し出せる。人が直したものと、人が入れたものは押し出せない', () => {
    const paid = { on, amount: 45 };
    const log = (record: object): Product =>
      ({ ...quoted(1), dividendLog: [record] }) as unknown as Product;
    const routine = { id: paidDividendId(paid), ...paid };
    expect(losesChecked(log(routine), quoted(1))).toBe(false);
    for (const change of [{ received: 3 }, { amount: 46 }, { on: '2026-12-24' }, { id: id(7) }]) {
      expect(losesChecked(log({ ...routine, ...change }), quoted(1))).toBe(true);
    }
  });
});
