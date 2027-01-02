// 保証の名前と、保証に結び付けた書類。機材・メーカー・型番は架空のもの
import { describe, expect, it } from 'vitest';
import { parseProduct as parsePrevious } from './before-place.fixture.ts';
import { deadlinesOf, noticeDaysOf } from './deadlines.ts';
import { manualToFetch, withFailedManual, withFoundManual, withManualRetried } from './manual.ts';
import { mergeProducts } from './merge.ts';
import {
  MAX_LIVE_RECORD_BYTES,
  MAX_WARRANTIES,
  MAX_WARRANTY_TEXT_LENGTH,
  parseProduct,
  type Product,
  type ProductLink,
  type Warranty,
} from './product.ts';
import { searchKeys } from './search.ts';
import { date, file, id, product, without } from './test-support.ts';
import { nameWarranty, withWarrantyIds } from './warranty-names.ts';
import { warrantyGroups, warrantyName, warrantyOf } from './warranty.ts';

const PANEL: Warranty = {
  ...{ id: id(1), type: 'maker', name: 'パネル', maker: '架空ソーラー', model: 'PN-1' },
  endsOn: date('2036-04-01'),
};
const BATTERY: Warranty = { id: id(2), type: 'maker', months: 120 };
const PANEL_LINK: ProductLink = {
  ...{ id: id(11), type: 'warranty', name: '保証書', url: 'https://example.com/panel' },
  warrantyId: PANEL.id,
};
const LOOSE_LINK: ProductLink = {
  ...{ id: id(12), type: 'warranty', name: '保証書', url: 'https://example.com/battery' },
};
const PAPER = { id: id(21), type: 'warranty', name: '保証書', files: [file] } as const;
const SOLAR: Product = {
  ...product,
  purchasedOn: date('2026-04-02'),
  warranties: [PANEL, BATTERY],
  documents: [{ ...PAPER, warrantyId: PANEL.id }],
  links: [PANEL_LINK, LOOSE_LINK],
};

const parsed = (from: unknown) => parseProduct(JSON.stringify(from));

describe('名前', () => {
  it('付けた名前と種類を出す。名前がなければメーカーと型番、どちらもなければ種類だけ', () => {
    expect(warrantyName(PANEL)).toBe('パネル（メーカー保証）');
    expect(warrantyName(without(PANEL, 'name'))).toBe('架空ソーラー PN-1（メーカー保証）');
    expect(warrantyName({ ...BATTERY, type: 'extended' })).toBe('延長保証');
    expect(warrantyName({ ...BATTERY, name: '蓄電池\n' })).toBe('蓄電池（メーカー保証）');
  });

  it('期限と検索に、名前を使う', () => {
    expect(
      deadlinesOf(SOLAR)
        .map(({ name }) => name)
        .sort(),
    ).toEqual(['パネル（メーカー保証）', 'メーカー保証'].sort());
    const added = (part: Product) => {
      const before = new Set(searchKeys({ ...SOLAR, warranties: [] }));
      return searchKeys(part).filter((key) => !before.has(key));
    };
    expect(added(SOLAR)).toHaveLength(3);
  });

  it('はじめの知らせる日は、名前に「車検」と入れても変わらない', () => {
    const [named] = deadlinesOf({ ...SOLAR, warranties: [{ ...PANEL, name: '車検' }] });
    expect(named && noticeDaysOf(SOLAR, named)).toEqual([90, 30, 7]);
  });

  it('後から名前だけを付ける。期限・知らせる日・知らない項目は変わらない', () => {
    const kept = { ...BATTERY, notice: [7], later: 1 };
    const named = nameWarranty(
      { ...SOLAR, warranties: [PANEL, kept] },
      BATTERY.id,
      { name: '蓄電池' },
      9,
    );
    expect(named).toEqual({
      ...SOLAR,
      warranties: [PANEL, { ...kept, name: '蓄電池' }],
      editedAt: 9,
    });
    expect(nameWarranty(named, BATTERY.id, {}, 10).warranties[1]).toEqual(kept);
  });

  it('決まりに合わない名前と結び付きは、読めないものにする', () => {
    expect(parsed(SOLAR).status).toBe('editable');
    for (const wrong of [
      { ...SOLAR, warranties: [{ ...PANEL, name: 1 }] },
      { ...SOLAR, links: [{ ...PANEL_LINK, warrantyId: 1 }] },
      { ...SOLAR, documents: [{ ...PAPER, warrantyId: {} }] },
    ]) {
      expect(parsed(wrong).status).not.toBe('editable');
    }
  });

  it('上限まで入れても、記録に収まる', () => {
    const text = 'あ'.repeat(MAX_WARRANTY_TEXT_LENGTH);
    const warranties = Array.from({ length: MAX_WARRANTIES }, (_, index): Warranty => ({
      ...{ id: id(index + 100), type: 'extended', name: text, maker: text, model: text },
      ...{ startsOn: date('2026-04-02'), endsOn: date('2036-04-01') },
    }));
    // 1 文字は、多くても 3 バイト
    expect(JSON.stringify({ ...product, warranties }).length * 3).toBeLessThan(
      MAX_LIVE_RECORD_BYTES,
    );
  });
});

describe('まとまり', () => {
  it('結び付いた書類とリンクを、保証ごとに分ける', () => {
    expect(warrantyGroups(SOLAR)).toEqual([
      { warranty: PANEL, documents: SOLAR.documents, links: [PANEL_LINK] },
      { warranty: BATTERY, documents: [], links: [] },
    ]);
  });

  it('名前も書類もない保証が 1 つだけなら、分けない。車・契約なども分けない', () => {
    expect(warrantyGroups({ ...SOLAR, warranties: [BATTERY] })).toEqual([]);
    expect(warrantyGroups({ ...SOLAR, warranties: [] })).toEqual([]);
    expect(warrantyGroups({ ...SOLAR, warranties: [PANEL] })).toHaveLength(1);
    for (const terms of [{ covers: '部品' }, { contact: '窓口' }]) {
      const described = { ...BATTERY, ...terms };
      expect(warrantyGroups({ ...SOLAR, warranties: [described] })).toHaveLength(1);
    }
    const linked = { ...LOOSE_LINK, warrantyId: BATTERY.id };
    expect(warrantyGroups({ ...SOLAR, warranties: [BATTERY], links: [linked] })).toHaveLength(1);
    expect(warrantyGroups({ ...SOLAR, kind: 'contract' })).toEqual([]);
  });

  it('保証が消えたら、書類は残り、結び付きだけが外れる', () => {
    const left = { ...SOLAR, warranties: [BATTERY] };
    expect(left.links?.map((link) => warrantyOf(left, link))).toEqual([undefined, undefined]);
    expect(parsed(left).status).toBe('editable');
  });

  it('続けて結び付けて、外す。触っていないものは変わらない', () => {
    const moved = withWarrantyIds(
      SOLAR,
      new Map([
        [LOOSE_LINK.id, BATTERY.id],
        [PAPER.id, undefined],
      ]),
      9,
    );
    expect(moved.links).toEqual([PANEL_LINK, { ...LOOSE_LINK, warrantyId: BATTERY.id }]);
    expect(moved.documents).toEqual([PAPER]);
    expect(moved.warranties).toBe(SOLAR.warranties);
  });

  it('待っている説明書の結び付きは、取り直しても残る', () => {
    const url = 'https://example.com/m.pdf';
    const waiting = withFoundManual(product, { url, documentId: id(30), warrantyId: PANEL.id });
    const retried = withManualRetried(withFailedManual(waiting, 'broken'), 9);
    expect(manualToFetch(retried)).toEqual({
      ...{ url, documentId: id(30), warrantyId: PANEL.id },
    });
  });
});

describe('2 台で直したとき', () => {
  const merge = (mine: Product, theirs: Product) => mergeProducts({ base: SOLAR, mine, theirs });
  const named = nameWarranty(SOLAR, BATTERY.id, { name: '蓄電池' }, 2000);

  it.each([[false], [true]])('同じ保証の名前と期限を別々に直したら、どちらも残る (%s)', (swap) => {
    const dated = {
      ...SOLAR,
      warranties: [PANEL, { ...BATTERY, months: 180 }],
      editedAt: 3000,
    };
    expect(swap ? merge(dated, named) : merge(named, dated)).toMatchObject({
      status: 'merged',
      product: { warranties: [PANEL, { ...BATTERY, name: '蓄電池', months: 180 }] },
    });
  });

  it('片方が結び付け、もう片方がリンクの名前を直したら、どちらも残る', () => {
    const linked = withWarrantyIds(SOLAR, new Map([[LOOSE_LINK.id, BATTERY.id]]), 2000);
    const renamed = { ...SOLAR, links: [PANEL_LINK, { ...LOOSE_LINK, name: '蓄電池の保証書' }] };
    expect(merge(linked, renamed)).toMatchObject({
      status: 'merged',
      product: {
        links: [PANEL_LINK, { ...LOOSE_LINK, name: '蓄電池の保証書', warrantyId: BATTERY.id }],
      },
    });
  });

  const linked = withWarrantyIds(SOLAR, new Map([[LOOSE_LINK.id, BATTERY.id]]), 2000);
  const relinked = withWarrantyIds(SOLAR, new Map([[PAPER.id, BATTERY.id]]), 2000);
  const longer = [PANEL, { ...BATTERY, months: 180 }];
  it.each([
    ['名前', named, { warranties: longer }],
    ['リンクの結び付き', linked, { links: [PANEL_LINK, { ...LOOSE_LINK, name: '控え' }] }],
    ['書類の結び付き', relinked, { documents: [{ ...PAPER, name: '控え', warrantyId: PANEL.id }] }],
  ])('%sを変えた製品を、もう片方が直してから消したら、聞かずに消さない', (_name, mine, part) => {
    const removed = { ...SOLAR, ...part, deletedAt: 3000, editedAt: 3000 };
    const conflicts = (deletedBy: string) => ({
      status: 'conflicted',
      conflicts: [{ item: 'deletion', deletedBy }],
    });
    expect(merge(mine, removed)).toMatchObject(conflicts('theirs'));
    expect(merge(removed, mine)).toMatchObject(conflicts('mine'));
    // 直していなければ、いままでどおり聞かずに消す
    expect(merge(SOLAR, removed)).toMatchObject({ status: 'merged', product: { deletedAt: 3000 } });
  });

  it('片方が書類を結び付け、もう片方がその名前を直したら、どちらも残る', () => {
    const renamed = { ...SOLAR, documents: [{ ...PAPER, name: '控え', warrantyId: PANEL.id }] };
    expect(merge(relinked, renamed)).toMatchObject({
      status: 'merged',
      product: { documents: [{ name: '控え', warrantyId: BATTERY.id }] },
    });
  });

  it('別の名前を付けたら、黙って片方を捨てずに、選んでもらう', () => {
    const other = nameWarranty(SOLAR, BATTERY.id, { name: 'バッテリー' }, 3000);
    expect(merge(named, other)).toMatchObject({
      status: 'conflicted',
      conflicts: [{ item: 'warranty', mine: { name: '蓄電池' }, theirs: { name: 'バッテリー' } }],
    });
  });

  it('片方が保証を消し、もう片方がリンクを結び付けても、リンクは消えない', () => {
    const linked = withWarrantyIds(SOLAR, new Map([[LOOSE_LINK.id, BATTERY.id]]), 2000);
    const removed = { ...SOLAR, warranties: [PANEL], editedAt: 3000 };
    const merged = merge(linked, removed);
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(merged.product.warranties).toEqual([PANEL]);
    expect(merged.product.links).toHaveLength(2);
    expect(warrantyGroups(merged.product)).toHaveLength(1);
  });
});

it('前の版が読んで直しても、名前と結び付きが残り、いまの版の直しとまとまる', () => {
  const read = parsePrevious(JSON.stringify(SOLAR));
  if (read.status !== 'editable') throw new Error('前の版で読めない');
  const edited = { ...read.product, note: '前の版で足した', editedAt: 2000 };
  expect(parsed(edited)).toEqual({
    status: 'editable',
    product: { ...SOLAR, note: '前の版で足した', editedAt: 2000 },
  });
  const mine = nameWarranty(SOLAR, BATTERY.id, { name: '蓄電池' }, 3000);
  expect(mergeProducts({ base: SOLAR, mine, theirs: edited })).toMatchObject({
    status: 'merged',
    product: { note: '前の版で足した', warranties: mine.warranties, links: SOLAR.links },
  });
});
