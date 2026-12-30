// 保証に名前を付け、書類とリンクを結び付ける。機材・メーカー・型番・URL は架空のもの
import {
  type CalendarDate,
  type LinkInput,
  MAX_WARRANTIES,
  mergeProducts,
  type Product,
} from '@torisetsu/domain/library';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { noticeToKeep } from '../src/contexts/library/application/entry-input.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  applyInput,
  blankWarranty,
  firstMistake,
  toInput,
  type WarrantyInput,
} from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { shorteningText, sideText } from '../src/contexts/library/ui/messages.ts';
import { isForm, newDocumentPath, routeOf } from '../src/contexts/library/ui/navigation.ts';
import { WarrantyChoice } from '../src/contexts/library/ui/warranty-choice.tsx';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
  personalOnly,
} from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const link = (number: number): LinkInput => ({
  ...{ type: 'warranty', name: '保証書' },
  url: `https://example.com/warranty/${String(number)}`,
});
const warranty = (part: Partial<WarrantyInput> = {}): WarrantyInput => ({
  ...blankWarranty('maker'),
  term: 120,
  ...part,
});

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

/** 名前のない保証が `count` 個ある製品 */
async function opened(count = 2): Promise<Library> {
  const library = await device.open(hanako);
  const warranties = Array.from({ length: count }, () => warranty());
  await library.edit().save(input({ purchasedOn: '2026-04-02', warranties }));
  await flush(library);
  return library;
}
const warrantiesOf = (library: Library) => only(library).product.warranties;
const linksOf = (library: Library) => only(library).product.links ?? [];
function at<Item>(items: readonly Item[], index: number): Item {
  const item = items[index];
  if (item === undefined) throw new Error(`${String(index)} がない`);
  return item;
}

describe('入力', () => {
  const [one, two] = [warranty({ name: ' パネル ', maker: '架空ソーラー' }), warranty()];

  it('名前・メーカー・型番を入れる。空なら入れない', () => {
    const made = applyInput(null, input({ warranties: [one, two] }), 5);
    expect(made?.warranties).toEqual([
      { id: one.id, type: 'maker', name: 'パネル', maker: '架空ソーラー', months: 120 },
      { id: two.id, type: 'maker', months: 120 },
    ]);
    if (!made) throw new Error('保存できない');
    const edited = toInput(made);
    const [first, second] = [at(edited.warranties, 0), at(edited.warranties, 1)];
    const cleared = [
      { ...first, name: '', maker: '' },
      { ...second, name: '蓄電池' },
    ];
    expect(applyInput(made, { ...edited, warranties: cleared }, 6)?.warranties).toEqual([
      { id: one.id, type: 'maker', months: 120 },
      { id: two.id, type: 'maker', name: '蓄電池', months: 120 },
    ]);
  });

  it('名前だけを入れた新しい保証は、黙って捨てずに、長さを選んでもらう', () => {
    const named = { ...one, term: 'none' as const };
    expect(firstMistake(input({ warranties: [named] }))).toEqual({ item: 'term', id: one.id });
    expect(applyInput(null, input({ warranties: [named] }), 5)).toBeNull();
    // 前からある保証を「なし」にするのは、消すこと
    const made = applyInput(null, input({ warranties: [one] }), 5);
    if (!made) throw new Error('保存できない');
    expect(firstMistake({ ...toInput(made), warranties: [named] }, made)).toBeNull();
    expect(applyInput(made, { ...toInput(made), warranties: [named] }, 6)?.warranties).toEqual([]);
  });

  it('上限より多くは入れない', () => {
    const many = Array.from({ length: MAX_WARRANTIES + 1 }, () => warranty());
    expect(applyInput(null, input({ warranties: many }), 5)).toBeNull();
    expect(applyInput(null, input({ warranties: many.slice(1) }), 5)).not.toBeNull();
  });
});

describe('後から直す', () => {
  it('期限を入れ直さずに、名前だけを続けて付ける', async () => {
    const library = await opened(3);
    const [a, b, c] = warrantiesOf(library);
    if (!a || !b || !c) throw new Error('保証がない');
    const { id } = only(library);
    const named = [
      { seen: a, names: { name: 'パネル' } },
      { seen: c, names: { name: '蓄電池', model: 'BT-1' } },
    ];
    expect(await library.entries.nameWarranties(id, named)).toBeNull();
    await flush(library);
    expect(warrantiesOf(await other.open(hanako))).toEqual([
      { ...a, name: 'パネル' },
      b,
      { ...c, name: '蓄電池', model: 'BT-1' },
    ]);
    // 見せていたものから変わっていたら、上書きしない
    expect(await library.entries.nameWarranties(id, named)).toBe('changed');
  });

  it('入れてあるリンクを、まとめて結び付け、外す', async () => {
    const library = await opened(4);
    const { id } = only(library);
    for (const number of [0, 1, 2, 3]) await library.addLink(id, link(number));
    const ids = warrantiesOf(library).map((each) => each.id);
    const all = linksOf(library).map((each, index) => ({
      ...{ id: each.id, from: undefined, to: at(ids, index) },
    }));
    expect(await library.entries.linkWarranties(id, all)).toBeNull();
    await flush(library);
    expect(linksOf(await other.open(hanako)).map(({ warrantyId }) => warrantyId)).toEqual(ids);
    expect(await library.entries.linkWarranties(id, all)).toBe('changed');
    const { id: moved, to } = at(all, 0);
    const off = [{ id: moved, from: to, to: undefined }];
    expect(await library.entries.linkWarranties(id, off)).toBeNull();
    expect(at(linksOf(library), 0)).not.toHaveProperty('warrantyId');
    // ない保証には結び付けない
    const lost = [{ id: moved, from: undefined, to: crypto.randomUUID() }];
    expect(await library.entries.linkWarranties(id, lost)).toBe('changed');
  });

  it('リンクは、保証を選んで足せる。直しても、結び付きは残る', async () => {
    const library = await opened();
    const { id } = only(library);
    const target = at(warrantiesOf(library), 1).id;
    expect(await library.addLink(id, link(1), target)).toBeNull();
    const added = at(linksOf(library), 0);
    expect(added.warrantyId).toBe(target);
    expect(await library.editLink(id, added, { ...link(1), name: '控え' })).toBeNull();
    expect(at(linksOf(library), 0)).toMatchObject({ name: '控え', warrantyId: target });
    // 入れている間に消えた保証なら、結び付けずに足す
    expect(await library.addLink(id, link(2), crypto.randomUUID())).toBeNull();
    expect(at(linksOf(library), 1)).not.toHaveProperty('warrantyId');
  });

  it('写真と PDF も、保証を選んで足せる。保証を消しても、書類は残る', async () => {
    const library = await opened();
    const { id } = only(library);
    const target = at(warrantiesOf(library), 1).id;
    const pdf = { bytes: new TextEncoder().encode('%PDF-1.7\n架空'), pages: 1 };
    const paper = { type: 'warranty', name: '保証書', pages: [], pdf, warrantyId: target } as const;
    expect(await library.addDocument(id, paper)).toBeNull();
    expect(only(library).product.documents).toMatchObject([{ warrantyId: target }]);
    const editor = library.edit(id);
    const before = toInput(editor.start);
    const warranties = before.warranties.map((each) =>
      each.id === target ? { ...each, term: 'none' as const } : each,
    );
    await editor.save({ ...before, warranties });
    expect(warrantiesOf(library)).toHaveLength(1);
    expect(only(library).product.documents).toHaveLength(1);
  });
});

const [PANEL, BATTERY] = ['a1', 'a2'].map((end) => `00000000-0000-4000-8000-0000000000${end}`) as [
  string,
  string,
];
const SOLAR: Product = {
  ...{ format: 1, name: '架空の太陽光発電', documents: [], editedAt: 1 },
  warranties: [
    { id: PANEL, type: 'maker', name: 'パネル', maker: '架空ソーラー', endsOn: day('2036-04-01') },
    { id: BATTERY, type: 'maker', endsOn: day('2041-04-01') },
  ],
  links: [{ id: 'l1', ...link(1), warrantyId: PANEL }],
};

it('保証に「車検」と名付けても、知らせる日の初めの値は変わらない', () => {
  const deadline = { item: 'warranty', name: '車検の機械（メーカー保証）', action: 'end' } as const;
  expect(noticeToKeep(SOLAR, deadline, [90, 30, 7])).toBeUndefined();
});

describe('見せ方', () => {
  it('書き出しの表に、保証の名前と、どの保証の書類かが入る', async () => {
    const items = [{ id: 'r1', product: SOLAR }];
    const read = () => Promise.reject(new Error('ファイルはない'));
    const { csv } = await exportedBy(exportProducts(personalOnly(items), 1, read));
    expect(csv).toContain('パネル（メーカー保証） 架空ソーラー');
    expect(csv).toContain('保証書（パネル） https://example.com/warranty/1');
  });

  it('重なりでは、保証の名前と、結び付ける保証の違いを見せる', () => {
    const change = (part: Partial<Product>, name: string) => ({
      ...SOLAR,
      ...part,
      warranties: [at(SOLAR.warranties, 0), { ...at(SOLAR.warranties, 1), name }],
    });
    const linkedTo = (warrantyId: string) => ({
      links: [{ ...at(SOLAR.links ?? [], 0), warrantyId }],
    });
    const base = { ...SOLAR, links: [{ id: 'l1', ...link(1) }] };
    const mine = change(linkedTo(PANEL), '蓄電池');
    const theirs = change(linkedTo(BATTERY), 'バッテリー');
    const merged = mergeProducts({ base, mine, theirs });
    if (merged.status !== 'conflicted') throw new Error('重ならない');
    const texts = merged.conflicts.map((conflict) => [
      sideText(conflict, 'mine', mine, theirs),
      sideText(conflict, 'theirs', theirs, mine),
    ]);
    const all = JSON.stringify(texts);
    expect(all).toContain('蓄電池（メーカー保証）');
    expect(all).toContain('バッテリー（メーカー保証）');
    expect(all).toContain('保証：パネル（メーカー保証）');
  });

  it('いっぱいのときは、保証を減らすように伝える', () => {
    const warranties = Array.from({ length: 20 }, () => warranty({ name: 'あ'.repeat(40) }));
    expect(shorteningText({ note: 'あ', warranties })).toContain('保証を減らす');
  });

  it('保証の書類を足す画面は、保証の ID を道に持つ。ほかの形の道は開かない', () => {
    const id = crypto.randomUUID();
    expect(routeOf(newDocumentPath(id, PANEL))).toMatchObject({
      ...{ screen: 'new-document', id, warrantyId: PANEL },
    });
    expect(isForm(newDocumentPath(id, PANEL))).toBe(true);
    expect(routeOf(newDocumentPath(id))).toMatchObject({ screen: 'new-document', id });
    expect(routeOf(`${newDocumentPath(id)}/x`)).not.toMatchObject({ screen: 'new-document' });
  });

  it('名前のない保証が 1 つだけなら、どの保証かを聞かない', () => {
    const html = (product: Product) =>
      renderToStaticMarkup(
        createElement(WarrantyChoice, { product, chosen: undefined, onChoose: () => undefined }),
      );
    const plain = { ...SOLAR, warranties: SOLAR.warranties.slice(1), links: [] };
    expect(html(plain)).toBe('');
    expect(html(SOLAR)).toContain('>パネル</option>');
    // 名前がなくて同じ見出しになるものは、順番で見分ける
    const same = { ...plain, warranties: [1, 2].map(() => warranty() as never) };
    expect(html(same)).toContain('メーカー保証（2 つ目）');
  });
});
