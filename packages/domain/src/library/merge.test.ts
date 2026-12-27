import { describe, expect, it } from 'vitest';
import { mergeProducts, sameContent, type Side } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import { date, document, file, id, product as base, warranty, without } from './test-support.ts';

type Change = Partial<Product> & Record<string, unknown>;

/** 元からの変え方を渡してまとめる。結果は、いつも読める形になる */
function merge(mine: Change, theirs: Change, choices?: Record<string, Side>, from: Product = base) {
  const versions = {
    base: from,
    mine: { ...from, editedAt: 2000, ...mine },
    theirs: { ...from, editedAt: 3000, ...theirs },
  };
  const result = mergeProducts(versions, choices);
  if (result.status === 'merged') {
    expect(parseProduct(JSON.stringify(result.product))).toEqual({
      status: 'editable',
      product: result.product,
    });
  }
  return result;
}
const merged = (change: Change, from: Product = base) => ({
  status: 'merged',
  product: { ...from, editedAt: 3000, ...change },
});
const withoutMaker = without(base, 'maker');
const removedDocument = { ...document, deletedAt: 1500 };
const renamedDocument = { ...document, name: '新しい名前' };

describe('片方だけが変えた、両方が同じ値にした', () => {
  it('違う項目の変更は、どちらも残る', () => {
    expect(merge({ name: '自分の名前' }, { model: 'HZ-200' })).toEqual(
      merged({ name: '自分の名前', model: 'HZ-200' }),
    );
    expect(merge({ model: 'HZ-200' }, { name: '相手の名前' })).toEqual(
      merged({ name: '相手の名前', model: 'HZ-200' }),
    );
  });

  it('同じ値にしたものは、重なりにしない', () => {
    expect(merge({ name: '同じ名前' }, { name: '同じ名前' })).toEqual(merged({ name: '同じ名前' }));
  });

  it('何も変わっていなければ、日時だけを新しいほうにする', () => {
    expect(merge({ editedAt: 5000 }, {})).toEqual(merged({ editedAt: 5000 }));
    expect(merge({}, {})).toEqual(merged({}));
  });

  it('任意の項目を、消すことと足すことも変更になる', () => {
    const versions = { base, mine: withoutMaker, theirs: { ...base, name: '相手の名前' } };
    expect(mergeProducts(versions)).toEqual({
      status: 'merged',
      product: { ...withoutMaker, name: '相手の名前' },
    });
    expect(merge({ maker: 'つきあかり' }, {}, {}, withoutMaker)).toEqual(
      merged({ maker: 'つきあかり' }, withoutMaker),
    );
  });

  it('保証と書類は、ID ごとに比べる', () => {
    const [mine, theirs] = [
      { ...warranty, id: id(12) },
      { ...warranty, id: id(13) },
    ];
    expect(
      merge(
        { warranties: [warranty, mine], documents: [renamedDocument] },
        { warranties: [warranty, theirs] },
      ),
    ).toEqual(merged({ warranties: [warranty, theirs, mine], documents: [renamedDocument] }));
  });

  it('消しただけのものは、消える', () => {
    expect(merge({ warranties: [], documents: [removedDocument] }, {})).toEqual(
      merged({ warranties: [], documents: [removedDocument] }),
    );
    expect(merge({}, { documents: [] })).toEqual(merged({ documents: [] }));
  });
});

describe('両方が別の値にした', () => {
  it('項目ごとに選んでもらい、選んだものでまとめる', () => {
    const mine = { name: '自分の名前', model: 'HZ-200', purchasedOn: date('2026-04-01') };
    const theirs = { name: '相手の名前', model: 'HZ-300', maker: 'つきあかり' };
    expect(merge(mine, theirs)).toEqual({
      status: 'conflicted',
      conflicts: [
        { key: 'name', item: 'name', mine: '自分の名前', theirs: '相手の名前' },
        { key: 'model', item: 'model', mine: 'HZ-200', theirs: 'HZ-300' },
      ],
    });
    // 選び終わるまで、まとめない
    expect(merge(mine, theirs, { name: 'mine' })).toMatchObject({
      status: 'conflicted',
      conflicts: [{ key: 'model' }],
    });
    expect(merge(mine, theirs, { name: 'mine', model: 'theirs' })).toEqual(
      merged({ ...mine, model: 'HZ-300', maker: 'つきあかり' }),
    );
  });

  it('呼び名・購入価格・メモ・手放した日も、項目ごとに選んでもらう', () => {
    const mine = {
      nickname: '寝室のエアコン',
      price: 0,
      note: '1 行目\n2 行目',
      disposedOn: date('2026-12-26'),
    };
    const theirs = {
      nickname: '居間のエアコン',
      price: 12_800,
      note: '1 行目',
      disposedOn: date('2026-12-27'),
    };
    const items = ['nickname', 'price', 'note', 'disposedOn'] as const;
    expect(merge(mine, theirs)).toEqual({
      status: 'conflicted',
      conflicts: items.map((item) => ({
        key: item,
        item,
        mine: mine[item],
        theirs: theirs[item],
      })),
    });
    const choices = { nickname: 'mine', price: 'theirs', note: 'theirs', disposedOn: 'mine' };
    expect(merge(mine, theirs, choices as Record<string, Side>)).toEqual(
      merged({ ...mine, price: 12_800, note: '1 行目' }),
    );
  });

  it('片方が手放し、もう片方が別の項目を直したら、両方を残す', () => {
    const disposed = { disposedOn: date('2026-12-27') };
    const edited = { note: '譲る相手が決まった', price: 100 };
    expect(merge(disposed, edited)).toEqual(merged({ ...disposed, ...edited }));
    expect(merge(edited, disposed)).toEqual(merged({ ...disposed, ...edited }));
    // 一覧に戻したことも、1 つの変更になる
    const from = { ...base, ...disposed };
    expect(
      mergeProducts({ base: from, mine: base, theirs: { ...from, note: '直したメモ' } }),
    ).toEqual({ status: 'merged', product: { ...base, note: '直したメモ' } });
  });

  it('同じ保証と、同じ書類の変更は、丸ごと選ぶ', () => {
    const [mineWarranty, theirWarranty] = [
      { ...warranty, months: 24 },
      { ...warranty, months: 36 },
    ];
    const theirDocument = { ...document, files: [{ ...file, id: id(32) }] };
    const mine = { warranties: [mineWarranty], documents: [renamedDocument] };
    const theirs = { warranties: [theirWarranty], documents: [theirDocument] };
    const [first, second] = [`warranty:${warranty.id}`, `document:${document.id}`];
    expect(merge(mine, theirs)).toEqual({
      status: 'conflicted',
      conflicts: [
        { key: first, item: 'warranty', mine: mineWarranty, theirs: theirWarranty },
        { key: second, item: 'document', mine: renamedDocument, theirs: theirDocument },
      ],
    });
    expect(merge(mine, theirs, { [first]: 'mine', [second]: 'theirs' })).toEqual(
      merged({ warranties: [mineWarranty], documents: [theirDocument] }),
    );
  });

  it('片方が値を消し、もう片方が直したときも選んでもらう', () => {
    const theirs = { ...base, maker: 'つきあかり' };
    const versions = { base, mine: withoutMaker, theirs };
    expect(mergeProducts(versions)).toMatchObject({
      conflicts: [{ key: 'maker', mine: undefined, theirs: 'つきあかり' }],
    });
    expect(mergeProducts(versions, { maker: 'mine' })).toEqual({
      status: 'merged',
      product: withoutMaker,
    });
  });
});

describe('片方が書類や保証を消し、もう片方が直した', () => {
  const edited = { warranties: [{ ...warranty, months: 24 }], documents: [renamedDocument] };

  it.each([
    ['印を付けた', { warranties: [], documents: [removedDocument] }],
    ['完全に消した', { warranties: [], documents: [] }],
  ])('%s ときも、直したほうを残す', (_name, removed) => {
    expect(merge(edited, removed)).toEqual(merged(edited));
    expect(merge(removed, edited)).toEqual(merged(edited));
  });

  it('両方が消したら、完全に消えたほうか、後に消したほうに合わせる', () => {
    const later = { ...document, deletedAt: 1800 };
    for (const [mine, theirs, expected] of [
      [[removedDocument], [later], [later]],
      [[later], [removedDocument], [later]],
      [[later], [], []],
      [[], [later], []],
    ]) {
      expect(merge({ documents: mine ?? [] }, { documents: theirs ?? [] })).toEqual(
        merged({ documents: expected ?? [] }),
      );
    }
  });

  it('両方が消していても、一緒に直した中身を黙って落とさない', () => {
    const added = { ...removedDocument, files: [file, { ...file, id: id(32) }] };
    const later = { ...document, deletedAt: 1800 };
    const expected = merged({ documents: [{ ...added, deletedAt: 1800 }] });
    expect(merge({ documents: [added] }, { documents: [later] })).toEqual(expected);
    expect(merge({ documents: [later] }, { documents: [added] })).toEqual(expected);
    expect(
      merge({ documents: [added] }, { documents: [{ ...later, name: '相手の名前' }] }),
    ).toMatchObject({ conflicts: [{ item: 'document' }] });
  });

  it('消えていた書類を片方が戻したら、戻す', () => {
    const from = { ...base, documents: [removedDocument] };
    expect(merge({ documents: [document] }, { name: '相手の名前' }, {}, from)).toEqual(
      merged({ documents: [document], name: '相手の名前' }, from),
    );
  });
});

describe('片方が製品を消し、もう片方が直した', () => {
  it.each(['mine', 'theirs'] as const)(
    '%s が消し、もう片方が確かめただけなら、聞かずに消す',
    (side) => {
      const agent = {
        name: '架空のお手伝いさん',
        at: 1,
        action: 'added',
        unchecked: ['name'],
      } as const;
      const removed = { deletedAt: 3000 };
      const checked = { agent: { ...agent, unchecked: [] } };
      const [mine, theirs] = side === 'mine' ? [removed, checked] : [checked, removed];
      expect(merge(mine, theirs, undefined, { ...base, agent })).toMatchObject({
        status: 'merged',
        product: { deletedAt: 3000, agent: { unchecked: [] } },
      });
    },
  );

  it.each(['mine', 'theirs'] as const)('%s が消したとき、戻すか捨てるかを選んでもらう', (side) => {
    const [deleted, edited] = [{ deletedAt: 1500 }, { name: '直した名前' }];
    const [mine, theirs] = side === 'mine' ? [deleted, edited] : [edited, deleted];
    const other = side === 'mine' ? 'theirs' : 'mine';

    expect(merge(mine, theirs)).toEqual({
      status: 'conflicted',
      conflicts: [{ key: 'deletion', item: 'deletion', deletedBy: side }],
    });
    expect(merge(mine, theirs, { deletion: other })).toEqual(merged({ name: '直した名前' }));
    expect(merge(mine, theirs, { deletion: side })).toEqual(
      merged({ name: '直した名前', deletedAt: 1500 }),
    );
  });

  it('捨てるなら、ほかの重なりは聞かない', () => {
    const [mine, theirs] = [{ deletedAt: 1500, name: '自分の名前' }, { name: '相手の名前' }];
    expect(merge(mine, theirs)).toMatchObject({
      conflicts: [{ key: 'deletion' }, { key: 'name' }],
    });
    expect(merge(mine, theirs, { deletion: 'theirs' })).toMatchObject({
      conflicts: [{ key: 'name' }],
    });
    expect(merge(mine, theirs, { deletion: 'mine' })).toEqual(merged(mine));
  });

  it('消しただけなら消え、両方が消したら後の日時にする', () => {
    expect(merge({ deletedAt: 1500 }, {})).toEqual(merged({ deletedAt: 1500 }));
    expect(merge({ deletedAt: 1800 }, { deletedAt: 1500, name: '相手の名前' })).toEqual(
      merged({ deletedAt: 1800, name: '相手の名前' }),
    );
  });

  it('消えていた製品を片方だけが戻したら、戻す', () => {
    const from = { ...base, deletedAt: 500 };
    const versions = { base: from, mine: base, theirs: { ...from, name: '相手の名前' } };
    expect(mergeProducts(versions)).toEqual({
      status: 'merged',
      product: { ...base, name: '相手の名前' },
    });
    // 相手が一度戻して、また消していたら、自動では決めない
    expect(mergeProducts({ ...versions, theirs: { ...from, deletedAt: 1500 } })).toMatchObject({
      conflicts: [{ key: 'deletion', deletedBy: 'theirs' }],
    });
  });
});

describe('知らない項目', () => {
  it('片方だけが変えたものは残し、消したものは消す', () => {
    const from = { ...base, color: '白', size: { width: 1, height: 2 } };
    const withoutColor = without(from, 'color');
    expect(
      mergeProducts({
        base: from,
        mine: withoutColor,
        theirs: { ...from, size: { height: 2, width: 3 } } as Product,
      }),
    ).toEqual({ status: 'merged', product: { ...withoutColor, size: { width: 3, height: 2 } } });
    expect(merge({ color: '黒', name: '自分の名前' }, { color: '黒' }, {}, from)).toEqual(
      merged({ color: '黒', name: '自分の名前' }, from),
    );
  });

  it('両方が別の値にしたら、選ばせずに更新を促す', () => {
    const expected = { status: 'update-required' };
    expect(merge({ color: '黒' }, { color: '青', name: '相手の名前' })).toEqual(expected);
    // 捨てることを選んでも同じ
    expect(merge({ color: '黒', deletedAt: 1500 }, { color: '青' }, { deletion: 'mine' })).toEqual(
      expected,
    );
  });

  it('保証と書類の中の、画面に出せない違いも、選ばせない', () => {
    const expected = { status: 'update-required' };
    const shop = { ...warranty, months: 24, shop: 'ほしぞら商店' };
    expect(merge({ warranties: [shop] }, { warranties: [{ ...warranty, months: 36 }] })).toEqual(
      expected,
    );
    const language = { ...renamedDocument, language: 'ja' };
    const receipt = { ...document, type: 'receipt' } as const;
    expect(merge({ documents: [language] }, { documents: [receipt] })).toEqual(expected);
    const rotated = { ...renamedDocument, files: [{ ...file, rotation: 90 }] };
    expect(merge({ documents: [rotated] }, { documents: [receipt] })).toEqual(expected);
    // 片方だけの変更なら残る
    expect(merge({ documents: [rotated] }, {})).toEqual(merged({ documents: [rotated] }));
  });

  it.each(['constructor', '__proto__', 'toString'])('%s という名前でも、値を落とさない', (name) => {
    const added = JSON.parse(
      JSON.stringify(base).replace(/}$/, `,${JSON.stringify(name)}:{"a":1}}`),
    ) as Product;
    const result = mergeProducts({ base, mine: added, theirs: { ...base, name: '相手の名前' } });
    if (result.status !== 'merged') throw new Error(result.status);
    expect(Object.getOwnPropertyDescriptor(result.product, name)?.value).toEqual({ a: 1 });
    expect(Object.getPrototypeOf(result.product)).toBe(Object.prototype);
  });
});

describe('元が分からない', () => {
  const versions = {
    base: null,
    mine: { ...base, name: '自分の名前', warranties: [warranty, { ...warranty, id: id(12) }] },
    theirs: { ...withoutMaker, name: '相手の名前', warranties: [{ ...warranty, months: 24 }] },
  };

  it('違う所を、片方にしかないものも含めて、すべて聞く', () => {
    const result = mergeProducts(versions);
    expect(result).toMatchObject({
      conflicts: [
        { key: 'name', mine: '自分の名前', theirs: '相手の名前' },
        { key: 'maker', mine: base.maker, theirs: undefined },
        { key: `warranty:${warranty.id}` },
        { key: `warranty:${id(12)}`, mine: { id: id(12) }, theirs: undefined },
      ],
    });
  });

  it('選んだとおりにまとめる', () => {
    const choices = {
      name: 'mine',
      maker: 'theirs',
      [`warranty:${warranty.id}`]: 'mine',
      [`warranty:${id(12)}`]: 'theirs',
    } as const;
    const { mine } = versions;
    expect(mergeProducts(versions, choices)).toEqual({
      status: 'merged',
      product: { ...without(mine, 'maker'), warranties: [warranty] },
    });
  });

  it('同じ中身なら、何も聞かない。消したかどうかも比べる', () => {
    expect(mergeProducts({ base: null, mine: base, theirs: { ...base, editedAt: 9 } })).toEqual({
      status: 'merged',
      product: base,
    });
    const deleted = { ...base, deletedAt: 5 };
    expect(mergeProducts({ base: null, mine: deleted, theirs: base })).toMatchObject({
      conflicts: [{ key: 'deletion', deletedBy: 'mine' }],
    });
    expect(sameContent(base, deleted)).toBe(false);
  });

  it('知らない項目が違えば、更新を促す', () => {
    const mine = { ...base, color: '白' };
    expect(mergeProducts({ base: null, mine, theirs: base })).toEqual({
      status: 'update-required',
    });
  });
});
