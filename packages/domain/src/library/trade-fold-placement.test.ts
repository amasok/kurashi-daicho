// 値の残っていない売買を 2 度数えた分から引くとき、入っている合計を取り違えない (docs/assets.md の「まとめ方」)。
// 性質のテストが見つけた入力を、小さくしたもの。値は架空のもの
import { describe, expect, it } from 'vitest';
import { without } from './entries.ts';
import { heldLot } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product, type Trade } from './product.ts';
import { careIdOf, date, stock } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';

const LOT = careIdOf(1);
const lot = { id: LOT, quantity: 1000, cost: 10 };
const base: Product = { ...stock, lots: [lot] };
const trade = (
  id: number,
  kind: 'buy' | 'sell',
  on: string,
  quantity: number,
  price?: number,
): Trade => ({
  ...{ id: careIdOf(id), lotId: LOT, on: date(on), kind, quantity },
  ...(price !== undefined && { price }),
});
const withTrades = (product: Product, ...added: readonly Trade[]): Product => ({
  ...product,
  trades: [...(product.trades ?? []), ...added],
});
/** 古いほうから `count` 個をまとめる */
const fold = (product: Product, count: number): Product =>
  foldTrades(product, (product.trades ?? []).length - count);
/** `price` を付けると、額も増える。値の残る 30 個を超えさせるための、後の日付の買い増し */
const later = (first: number, count: number): Trade[] =>
  Array.from({ length: count }, (_, index) => trade(first + index, 'buy', '2025-01-03', 1, 7));

function totals({ trades = [], tradeSums = [] }: Product) {
  const of = (kind: string) => {
    const [sums, listed] = [tradeSums, trades].map((each) =>
      (each as readonly { kind: string }[]).filter((item) => item.kind === kind),
    ) as unknown as [NonNullable<Product['tradeSums']>, readonly Trade[]];
    return {
      count: listed.length + sums.reduce((all, { count }) => all + count, 0),
      unpriced:
        listed.filter(({ price }) => price === undefined).length +
        sums.reduce((all, { unpriced = 0 }) => all + unpriced, 0),
      quantity:
        listed.reduce((all, { quantity }) => all + quantity, 0) +
        sums.reduce((all, { quantity }) => all + Number(quantity) / 1e4, 0),
      amount:
        listed.reduce((all, { quantity, price = 0 }) => all + quantity * price, 0) +
        sums.reduce((all, { amount }) => all + Number(amount) / 1e8, 0),
    };
  };
  return { buy: of('buy'), sell: of('sell') };
}

function merged(from: Product | null, mine: Product, theirs: Product): Product {
  const result = mergeProducts({ base: from, mine, theirs });
  if (result.status !== 'merged') return expect.fail(result.status);
  expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
  return result.product;
}
const bothWays = (from: Product | null, a: Product, b: Product) => [
  merged(from, a, b),
  merged(from, b, a),
];

// 値段のない売りの合計 (1/1〜1/2) と、同じ 1/2 の、値段のある売りの合計ができる
const shared = [
  trade(110, 'buy', '2025-01-01', 2),
  trade(120, 'sell', '2025-01-01', 27),
  trade(101, 'sell', '2025-01-02', 1),
  trade(102, 'sell', '2025-01-02', 3, 1),
  trade(103, 'sell', '2025-01-02', 5),
];

describe('同じ日に、同じことの合計が 2 つあるとき', () => {
  const from = fold(withTrades(base, ...shared), 3);
  const few = fold(from, 1);
  const added = later(400, 31);
  const many = fold(withTrades(from, ...added), 33);

  it('前提: 同じ日にかかる売りの合計が 2 つあり、片方に、まとめた売買の値が残っていない', () => {
    const sells = few.tradeSums?.filter(({ kind, to }) => kind === 'sell' && to === '2025-01-02');
    expect(sells).toHaveLength(2);
    expect(many.tradeFoldedIds).toContain(careIdOf(102));
  });

  it('額も、数と同じ売買から引く', () => {
    const all = withTrades(base, ...shared, ...added);
    for (const product of bothWays(from, few, many)) {
      expect(totals(product)).toEqual(totals(all));
      expect(heldLot(product, lot)).toEqual(heldLot(foldTrades(all, 0), lot));
    }
  });
});

it('2 台が別々の値段に直してからまとめ、値が残っていなくても、どちらか一方の値だけを数える', () => {
  const sold = trade(101, 'sell', '2025-01-01', 3, 100);
  const other = trade(102, 'sell', '2025-01-02', 5, 100);
  const from = withTrades(base, sold, other);
  const [added, more] = [later(400, 31), later(500, 31)];
  const [low, high] = [250, 400].map((price) => ({ ...sold, price })) as [Trade, Trade];
  const mine = fold(withTrades(base, low, other, ...added), 33);
  const theirs = fold(withTrades(base, high, other, ...more), 33);
  const either = [low, high].map((each) =>
    totals(withTrades(base, each, other, ...added, ...more)),
  );
  for (const product of bothWays(from, mine, theirs)) {
    expect(either).toContainEqual(totals(product));
  }
});

it('値の残っていない 2 つの売買が、同じ日の別々の合計に入っていれば、それぞれの合計から引く', () => {
  const [free, paid] = [
    trade(101, 'sell', '2025-01-02', 1),
    trade(102, 'sell', '2025-01-02', 1, 1),
  ];
  const from = withTrades(base, free, paid);
  const day = { from: date('2025-01-02'), to: date('2025-01-02') };
  const one = { ...day, lotId: LOT, kind: 'sell' as const, count: 1, quantity: '10000' };
  // 値段のある分の合計を先に並べる。日付だけで選ぶと、値段のない売買も、そこから引いてしまう
  const folded = (id: number): Product => ({
    ...base,
    tradeFoldedIds: [free.id, paid.id],
    tradeSums: [
      { ...one, id: careIdOf(id), amount: '100000000' },
      { ...one, id: careIdOf(id + 1), amount: '0', unpriced: 1 },
    ],
  });
  for (const product of bothWays(from, folded(200), folded(300))) {
    expect(totals(product)).toEqual(totals(from));
  }
});

it('先に別の合計へ入れてしまい、残りが収まらなくなっても、もう片方だけがまとめた分の額は変わらない', () => {
  const prices = [2, 1, 1];
  const shared = prices.map((price, index) => trade(101 + index, 'sell', '2025-01-02', 1, price));
  const own = trade(200, 'sell', '2025-01-02', 1, 1);
  const from = withTrades(base, ...shared);
  const sumOf = (id: number, count: number, amount: number) => ({
    ...{ id: careIdOf(id), lotId: LOT, kind: 'sell' as const, count },
    ...{ from: date('2025-01-02'), to: date('2025-01-02') },
    ...{ quantity: String(count * 1e4), amount: String(amount * 1e8) },
  });
  const tradeFoldedIds = shared.map(({ id }) => id);
  // 301 には 1 円の 2 つ、302 には 2 円と `own` が入っている。額だけでは、2 円の 1 つが 301 にも収まる
  const mine: Product = {
    ...base,
    tradeFoldedIds,
    tradeSums: [sumOf(301, 2, 2), sumOf(302, 2, 3)],
    tradeFolded: [{ id: own.id, sum: careIdOf(302), quantity: 1, price: 1 }],
  };
  // `own` の値も残っていない。残りの数と額だけから決める
  const forgotten = {
    ...without(mine, ['tradeFolded']),
    tradeFoldedIds: [...tradeFoldedIds, own.id],
  };
  const theirs: Product = { ...base, tradeFoldedIds, tradeSums: [sumOf(401, 3, 4)] };
  for (const side of [mine, forgotten]) {
    for (const product of bothWays(from, side, theirs)) {
      expect(totals(product)).toEqual(totals(withTrades(from, own)));
    }
  }
});

it('覚えている合計が違っていれば、2 つの合計を 1 つにして合わせる。残した ID は、その合計を指す', () => {
  const [free, paid] = [
    trade(101, 'sell', '2025-01-01', 1),
    trade(102, 'sell', '2025-01-03', 2, 1),
  ];
  const sumOf = (id: number, { on, quantity, price }: Trade) => ({
    ...{ id: careIdOf(id), lotId: LOT, kind: 'sell' as const, from: on, to: on, count: 1 },
    ...{ quantity: String(quantity * 1e4), amount: String(quantity * (price ?? 0) * 1e8) },
    ...(price === undefined && { unpriced: 1 }),
  });
  // `paid` は 202 に入っているのに、201 に入れたと覚えている
  const mine: Product = {
    ...base,
    tradeSums: [sumOf(201, free), sumOf(202, paid)],
    tradeFolded: [
      { id: free.id, sum: careIdOf(201), quantity: 1 },
      { id: paid.id, sum: careIdOf(201), quantity: 2, price: 1 },
    ],
  };
  const theirs = fold(withTrades(base, paid), 1);
  const product = merged(null, mine, theirs);
  expect(totals(product)).toEqual(totals(withTrades(base, free, paid)));
  const ids = product.tradeSums?.map(({ id }) => id);
  expect(product.tradeFolded).toHaveLength(2);
  for (const { sum } of product.tradeFolded ?? []) expect(ids).toContain(sum);
});

it('まとめた値はあるのに、入れた合計が記録になくても、まとめたことを忘れず、2 度数えない', () => {
  const [first, second] = [
    trade(101, 'buy', '2025-01-01', 1, 10),
    trade(102, 'buy', '2025-01-02', 2, 10),
  ];
  const from = withTrades(base, first, second);
  const added = later(400, 95);
  const all = withTrades(from, ...added);
  const folded = fold(all, 97);
  // 前の版が残した形。`second` は 101 の合計に入っているのに、なくなった合計を指している
  const theirs: Product = {
    ...folded,
    tradeFoldedIds: folded.tradeFoldedIds?.slice(-60) ?? [],
    tradeFolded: [
      ...(folded.tradeFolded?.slice(1) ?? []),
      { id: second.id, sum: careIdOf(999), quantity: 2, price: 10 },
    ],
  };
  const mine = fold(from, 2);
  for (const product of bothWays(from, mine, theirs)) {
    expect(totals(product)).toEqual(totals(all));
    const kept = [
      ...(product.tradeFolded ?? []),
      ...(product.tradeFoldedIds ?? []).map((id) => ({ id })),
    ];
    expect(kept.map(({ id }) => id)).toContain(second.id);
  }
});

it('片方が忘れるほど前にまとめた ID は、もう片方がまとめたばかりでも、新しいものとして残さない', () => {
  // 残すと、次に重ねるときに、元の記録より後にまとめたものと取り違えて、忘れた売買を 2 度数える
  const first = trade(101, 'buy', '2025-01-01', 1, 10);
  const from = withTrades(base, first);
  const theirs = fold(withTrades(from, ...later(400, 95)), 96);
  const mine = fold(from, 1);
  const idsOf = ({ tradeFolded = [], tradeFoldedIds = [] }: Product) => [
    ...tradeFoldedIds,
    ...tradeFolded.map(({ id }) => id),
  ];
  expect(idsOf(theirs)).not.toContain(first.id);
  expect(idsOf(mine)).toEqual([first.id]);
  for (const product of bothWays(from, mine, theirs)) {
    expect(idsOf(product)).toHaveLength(90);
    expect(idsOf(product)).not.toContain(first.id);
  }
});

describe('元の記録が分からず、まとめた値の指す合計が、記録にないとき', () => {
  const [x, y] = [trade(101, 'buy', '2025-01-01', 3, 10), trade(102, 'buy', '2025-01-02', 5, 10)];
  const [own, other] = [
    trade(200, 'buy', '2025-01-03', 7, 10),
    trade(300, 'buy', '2025-01-03', 11, 10),
  ];
  /** `x` の値だけ、なくなった合計を指す */
  const stray = (product: Product): Product => ({
    ...product,
    tradeFolded:
      product.tradeFolded?.map((entry) =>
        entry.id === x.id ? { ...entry, sum: careIdOf(999) } : entry,
      ) ?? [],
  });
  const both = fold(withTrades(base, x, y), 2);

  it('両方が同じ値を持っていても、2 度数えない', () => {
    const [mine, theirs] = [own, other].map((each) => fold(withTrades(stray(both), each), 1));
    for (const product of bothWays(null, mine ?? base, theirs ?? base)) {
      expect(totals(product)).toEqual(totals(withTrades(base, x, y, own, other)));
    }
  });

  it('もう片方に ID しか残っていなくても、2 度数えない', () => {
    const mine = fold(withTrades(stray(both), own), 1);
    const known = fold(withTrades(both, other), 1);
    const theirs = {
      ...known,
      tradeFolded: known.tradeFolded?.filter(({ id }) => id !== x.id) ?? [],
      tradeFoldedIds: [x.id],
    };
    for (const product of bothWays(null, mine, theirs)) {
      expect(totals(product)).toEqual(totals(withTrades(base, x, y, own, other)));
    }
  });

  it('もう片方の並びにまだあれば、その値で数える', () => {
    const mine = stray(both);
    const many = later(400, 100);
    const theirs = withTrades(fold(withTrades(base, ...many), 100), x, y);
    for (const product of bothWays(null, mine, theirs)) {
      expect(totals(product)).toEqual(totals(withTrades(base, x, y, ...many)));
    }
  });
});

it('元の記録がまとめて忘れたものを、前の版が新しいものとして戻していても、合計から引かない', () => {
  const from = fold(withTrades(base, ...later(400, 95)), 95);
  const [forgotten] = later(400, 1);
  const sum = from.tradeSums?.[0]?.id ?? '';
  expect(from.tradeFoldedIds).not.toContain(forgotten?.id);
  // 合計は増えていないのに、忘れたはずの ID が、値と一緒に戻っている
  const back: Product = {
    ...from,
    tradeFolded: [
      ...(from.tradeFolded?.slice(1) ?? []),
      { id: forgotten?.id ?? '', sum, quantity: 1, price: 7 },
    ],
  };
  const mine = fold(withTrades(back, trade(200, 'sell', '2025-02-01', 1, 5)), 1);
  for (const product of bothWays(from, mine, back)) {
    expect(totals(product)).toEqual(totals(mine));
  }
});

it('送った後に返事が届かず、同じ元からもう 1 度重ねても、足してまとめた売買を 2 度数えない', () => {
  const from = withTrades(base, trade(101, 'buy', '2025-01-01', 3, 10));
  const mine = fold(withTrades(from, trade(200, 'buy', '2025-01-02', 5, 20)), 2);
  // もう 1 台が先に多くまとめて送っていたので、重ねた記録には、自分の売買の値が残っていない
  const others = later(400, 40);
  const theirs = fold(withTrades(mine, ...others), 40);
  expect(theirs.tradeFoldedIds).toContain(careIdOf(200));
  const all = withTrades(from, trade(200, 'buy', '2025-01-02', 5, 20), ...others);
  for (const product of bothWays(from, mine, theirs)) {
    expect(totals(product)).toEqual(totals(all));
  }
});

it('もう 1 度重ねるとき、どちらにも値が残っていなくても、多くまとめたほうの合計を使う', () => {
  const from = withTrades(base, trade(101, 'buy', '2025-01-01', 3, 10));
  const [own, others] = [later(400, 40), later(500, 20)];
  const mine = fold(withTrades(from, ...own), 41);
  const theirs = fold(withTrades(mine, ...others), 20);
  for (const product of bothWays(from, mine, theirs)) {
    expect(totals(product)).toEqual(totals(withTrades(from, ...own, ...others)));
  }
});
