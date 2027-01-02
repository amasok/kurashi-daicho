// `Product` のどの項目も、まとめるときに黙って消えない
import { describe, expect, it } from 'vitest';
import type { CalendarDate } from './calendar-date.ts';
import { mergeProducts, type Side } from './merge.ts';
import {
  type AgentMark,
  parseProduct,
  type Product,
  type ProductDocument,
  type Warranty,
} from './product.ts';
import { careIdOf, date, id, without } from './test-support.ts';

/** 省ける項目も、入れ子の中まで、すべて書いたもの。項目を足すと、下の `full` が型の誤りになる */
type Filled<T> = T extends string | number | boolean
  ? T
  : T extends readonly (infer Item)[]
    ? readonly Filled<Item>[]
    : { readonly [Name in keyof Required<T>]: Filled<NonNullable<T[Name]>> };
type FullProduct = Filled<Omit<Product, 'warranties' | 'documents' | 'agent'>> & {
  /** 前の内容は、確かめてもらう項目の分だけを残し、ほかは捨てる (`agent-before.test.ts`) */
  readonly agent: Filled<Omit<AgentMark, 'before'>>;
  /** 2 つ目は、消していない写真 */
  readonly documents: readonly [Filled<ProductDocument>, ...ProductDocument[]];
  /** 終わりは、長さか日付のどちらか */
  readonly warranties: readonly (Filled<Omit<Warranty, 'months' | 'endsOn'>> & {
    readonly months: number;
  })[];
};

const day: CalendarDate = date('2026-06-01');
const url = 'https://example.com/a';
const track = {
  until: '2026-03',
  done: ['2026-05'],
  moved: [{ month: '2026-04', on: date('2026-04-13'), tries: 1 }],
  again: ['2026-02'],
};

const full = {
  ...{ format: 4, kind: 'contract', name: '架空のもの', nickname: '呼び名', maker: 'ほしぞら' },
  ...{ model: 'HZ-1', place: '棚', purchasedOn: day, price: 1000, note: 'メモ', siteUrl: url },
  ...{ shop: 'ほしぞら電器', orderNumber: 'A-1' },
  disposedOn: day,
  warranties: [
    {
      ...{ id: id(11), type: 'maker', name: 'パネル', maker: 'ほしぞら', model: 'P-1' },
      ...{ covers: '部品', contact: '窓口' },
      ...{ startsOn: day, months: 12, notice: [30] },
    },
  ],
  documents: [
    {
      ...{ id: id(21), type: 'other', name: '控え', deletedAt: 5, sourceUrl: url },
      warrantyId: id(11),
      files: [{ id: id(31), key: 'A'.repeat(43), type: 'pdf', size: 1000, pages: 1 }],
    },
    { id: id(24), type: 'other', name: '写真', files: [] },
  ],
  links: [{ id: id(35), type: 'other', name: '説明', url, warrantyId: id(11) }],
  deadlines: [{ id: id(41), name: '更新', action: 'renew', dueOn: day, months: 12, notice: [7] }],
  payments: [
    {
      ...{ id: id(51), name: '月額', deadlineId: id(41), stoppedOn: day },
      loan: { balance: 1000, on: day, rate: 1300 },
    },
  ],
  history: [
    {
      ...{ id: id(61), on: day, deadlineId: id(41), previousDueOn: day, paymentId: id(51) },
      ...{ amount: 10.5, currency: 'usd', every: 1, note: 'メモ' },
    },
  ],
  standard: { quantity: 1, unit: 'kg' },
  purchases: [
    { id: id(71), on: day, price: 100, quantity: 1, unit: 'kg', shop: '架空の店', note: 'メモ' },
  ],
  stocks: [{ id: careIdOf(21), on: day, quantity: 2, unit: 'kg', extra: 1 }],
  care: [{ id: careIdOf(1), name: '掃除', every: 6, unit: 'month', distance: 5000, notice: [7] }],
  careLog: [
    {
      ...{ id: careIdOf(11), taskId: careIdOf(1), on: day, price: 100, shop: '架空の店' },
      ...{ odometer: 100, note: 'メモ' },
    },
  ],
  vehicle: {
    ...{ firstRegistered: '2026-03', grade: 'G', color: '白', odometer: 10, fuel: 'regular' },
    ...{ tank: 42, tire: 'T', oil: '0W-20', oilQuantity: 4, battery: 'B', wiper: 'W' },
  },
  vehicleNumbers: { plate: '架空 00-00', chassis: 'ABC-0' },
  fuel: [
    {
      ...{ id: careIdOf(31), on: day, price: 100, quantity: 1, odometer: 100, partial: true },
      ...{ shop: '架空の店', note: 'メモ', edited: true },
    },
  ],
  fuelYears: [{ year: 2025, count: 1, price: 100, quantity: 1, from: 1, to: 9 }],
  fuelFolded: [{ id: careIdOf(32), year: 2025, price: 100, quantity: 1 }],
  asset: {
    ...{ type: 'etf', typeChosen: true, currency: 'usd', code: 'ZZZZ', sector: '業種' },
    ...{
      region: '米国',
      holder: 'はると',
      per: 1,
      purity: '99.99%',
      highDividend: true,
      payoutRatio: 30,
    },
    ...{ earningsOn: day, earningsCheckedAt: 1 },
    ...{ dividendsCheckedAt: 1, benefitsCheckedAt: 1, settlesNextDay: true, rateCheckedAt: 1 },
    ...{ yieldRate: 4250, paid: { yen: 100, on: day, balance: 1 } },
    profile: { text: 'メモ', on: day },
    distribution: { day: 15, months: [3] },
    bond: {
      ...{ rate: 1250, months: [6], maturesOn: day, retail: true, floating: true, notice: [7] },
    },
  },
  lots: [
    {
      ...{ id: careIdOf(41), holder: 'はると', account: '架空証券', wrapper: 'general' },
      ...{ quantity: 10, weight: 100, cost: 50, usdSen: 15_000, shop: '架空の店' },
      boughtOn: date('2025-01-06'),
      split: { on: day, shop: '店', fee: 1, weight: 1000, quantity: 1, into: 10, paid: 100 },
      plans: [{ from: '2026-01', until: '2026-05', amount: 100, day: 10 }],
      reinvests: [{ from: '2026-01', until: '2026-05' }],
    },
  ],
  quotes: [
    {
      on: date('2025-12-01'),
      price: 100,
      checkedAt: 3,
      carried: { on: date('2025-11-04'), at: 3 },
    },
  ],
  quotesGone: [{ on: date('2026-05-02'), at: 1 }],
  balances: [{ on: date('2026-05-03'), amount: 1000, checkedAt: 1 }],
  dividends: [
    {
      ...{ id: careIdOf(51), amount: 1, month: 6, holdUntil: '03-29', notice: [7] },
      checkedAt: 1,
    },
  ],
  dividendLog: [{ id: careIdOf(53), on: day, amount: 1, received: 8 }],
  benefits: [
    {
      ...{ id: careIdOf(55), name: '買い物券', kind: 'amount', months: [3], spend: 1, cap: 1 },
      ...{ unused: true, note: 'メモ', steps: [{ quantity: 100, value: 1000 }] },
    },
  ],
  trades: [
    {
      ...{ id: careIdOf(61), lotId: careIdOf(41), on: day, kind: 'buy', quantity: 1 },
      ...{ price: 100, cost: 100, usdSen: 15_000, weight: 100, from: 'plan' },
    },
  ],
  tradeSums: [
    {
      ...{ id: careIdOf(63), lotId: careIdOf(41), kind: 'buy', from: date('2025-02-03') },
      ...{ to: date('2025-02-04'), count: 3, quantity: '30000', amount: '200000000' },
      ...{ unpriced: 1, yen: '15000', unrated: 1, weight: 100 },
    },
  ],
  tradeFolded: [{ id: careIdOf(63), sum: careIdOf(63), quantity: 1, price: 100, usdSen: 15_000 }],
  tradeFoldedIds: [careIdOf(65)],
  stockSplits: [
    {
      ...{ id: careIdOf(66), on: date('2025-12-01'), from: 1, to: 5, done: true },
      lots: [{ id: careIdOf(41), held: 1, quantity: 5 }],
      dividends: [{ id: careIdOf(51), before: 5, after: 1 }],
      ...{ keepsDividends: true, benefitsSeen: true },
    },
  ],
  rounds: [{ id: careIdOf(41), plan: track, reinvest: track }],
  targets: [{ id: id(81), kind: 'person' }],
  cancellation: { web: true, url, phone: '000-0000', fee: 'なし', note: 'メモ' },
  disposal: { how: 'sold', amount: 100, to: '架空の店', note: 'メモ' },
  schedule: {
    ...{ repeat: 'weekly', time: '07:15', date: day, weekdays: [1], day: 1, from: 1, again: 1 },
    ...{ to: ['all'], hidesText: true },
  },
  picture: { documentId: id(24), thumbnail: 'AAAA' },
  agent: { name: '架空', at: 1, action: 'added', unchecked: [], by: 'a' },
  manual: { status: 'failed', url, documentId: id(22), reason: 'x', warrantyId: id(11) },
  sitePicture: { status: 'failed', url, documentId: id(23), tries: 1, reason: 'x' },
  ...{ editedAt: 1000, deletedAt: 2000 },
} as const satisfies FullProduct;

const read = (value: unknown): Product | undefined => {
  const parsed = parseProduct(JSON.stringify(value));
  return parsed.status === 'editable' ? parsed.product : undefined;
};

/** 写真があれば、公式サイトの写真はもう待たないので、同時には入らない */
const variants = (['sitePicture', 'picture'] as const).map((name) => without(full, name));
const productOf = (value: unknown): Product => {
  const product = read(value);
  if (!product) throw new Error('読めない');
  return product;
};

type Path = readonly (string | number)[];
type Node = Record<string | number, unknown>;
const at = (value: unknown, path: Path): unknown =>
  path.reduce<unknown>((each, name) => (each as Node)[name], value);
/** 中のものも含めた、項目か並びの要素の場所 */
const pathsIn = (value: unknown, path: Path = []): Path[] =>
  typeof value !== 'object' || value === null
    ? []
    : Object.keys(value).flatMap((name) => {
        const next = [...path, Array.isArray(value) ? Number(name) : name];
        return [next, ...pathsIn((value as Node)[name], next)];
      });
const nameOf = (path: Path) => path.filter((name) => typeof name === 'string').join('.');
const edited = (
  from: unknown,
  path: Path,
  edit: (parent: Node, name: string | number) => void,
): unknown => {
  const copy: unknown = JSON.parse(JSON.stringify(from));
  edit(at(copy, path.slice(0, -1)) as Node, path.at(-1) ?? '');
  return copy;
};

/** 重なりは、すべて `side` を選ぶ */
function merge(base: Product | null, mine: Product, theirs: Product, side: Side) {
  const all = { base, mine, theirs };
  const choices: Record<string, Side> = {};
  // 銘柄のことを選ぶと、その後で聞かれるものがある
  for (;;) {
    const result = mergeProducts(all, choices);
    if (result.status !== 'conflicted') return result;
    const asked = result.conflicts.filter(({ key }) => !(key in choices));
    if (asked.length === 0) throw new Error('選んでも進まない');
    for (const { key } of asked) choices[key] = side;
  }
}

it('すべての項目が入った記録を読めて、そのまま残る', () => {
  for (const variant of variants) {
    const product = productOf(variant);
    expect(merge(product, product, product, 'mine')).toEqual({
      status: 'merged',
      product: variant,
    });
  }
});

/** 人が入れた値ではないので、聞かずに相手に合わせるもの。相手に入れたときだけを見る */
const FROM_THEIRS = [
  // 確かめた時刻だけの違いは、後のほう。同じなら相手
  ...['asset.dividendsCheckedAt', 'asset.benefitsCheckedAt', 'asset.rateCheckedAt'],
  // 次の決算発表日は、後で確かめたほう。同じなら相手
  ...['asset.earningsOn', 'asset.earningsCheckedAt'],
  // 合計が同じなら、合計と一緒に相手のものを使う
  ...['tradeFolded', 'tradeFolded.price', 'tradeFolded.usdSen'],
  // エージェントの印は、後のほう。同じなら相手
  'agent.by',
];
/** 元が分からないときだけ、相手に合わせるもの */
const FROM_THEIRS_WITHOUT_BASE = ['manual', 'sitePicture'];

describe('片方だけに入れた項目', () => {
  const removable = variants.flatMap((variant) =>
    pathsIn(variant)
      .filter((path) => typeof path.at(-1) === 'string')
      .flatMap((path) => {
        const less = read(
          edited(variant, path, (parent, name) => Reflect.deleteProperty(parent, name)),
        );
        return less ? [{ name: nameOf(path), path, less, product: productOf(variant) }] : [];
      }),
  );

  it.each(removable)('$name は、どちらに入れても残る', ({ path, less, product }) => {
    const name = nameOf(path);
    const isAsked = !FROM_THEIRS.includes(name);
    const isTop = path.length === 1;
    const merged = [
      merge(less, less, product, 'theirs'),
      ...(isAsked ? [merge(less, product, less, 'mine')] : []),
      ...(isTop ? [merge(null, less, product, 'theirs')] : []),
      ...(isTop && isAsked && !FROM_THEIRS_WITHOUT_BASE.includes(name)
        ? [merge(null, product, less, 'mine')]
        : []),
    ].map((each) => (each.status === 'merged' ? at(each.product, path) : each.status));
    expect(merged).toEqual(merged.map(() => at(product, path)));
  });
});

it('両方が入れた、別々の知らない項目を、人に選ばせて捨てない', () => {
  const silent = variants.flatMap((variant) =>
    [[], ...pathsIn(variant)].flatMap((path: Path) => {
      const value = at(variant, path);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
      const [mine, theirs] = [1, 2].map((later) =>
        productOf(
          path.length === 0
            ? { ...variant, later }
            : edited(variant, path, (parent, name) => {
                parent[name] = { ...value, later };
              }),
        ),
      );
      if (!mine || !theirs) return [];
      const { status } = mergeProducts({ base: productOf(variant), mine, theirs });
      return status === 'update-required' ? [] : [nameOf(path)];
    }),
  );
  expect([...new Set(silent)].sort()).toEqual([
    // どれも、人に聞かずにまとめるもの。入れ子の形を足して、ここに名前が出たら、`merge.ts` の `UNSEEN_VALUES` に足す
    ...['agent', 'balances', 'fuelFolded', 'manual'],
    // 写真は、絵を見て選んでもらう
    'picture',
    ...['quotes', 'quotes.carried', 'quotesGone'],
    ...['rounds', 'rounds.plan', 'rounds.plan.moved', 'rounds.reinvest', 'rounds.reinvest.moved'],
    ...['sitePicture', 'tradeFolded'],
  ]);
});
