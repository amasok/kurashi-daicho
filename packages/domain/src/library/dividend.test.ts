// 配当の計算・記録・まとめ方・期限 (docs/assets.md の A-3)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addedByAgent, uncheckedItems } from './agent-mark.ts';
import { heldLots, lotFigures } from './holding.ts';
import { canChangeType, withAsset } from './asset-record.ts';
import { parseProduct as parsePrevious } from './before-place.fixture.ts';
import { nextDueOn, shownDeadlines } from './deadlines.ts';
import {
  addDividendRecord,
  type DividendInput,
  removeDividendRecord,
  replaceDividendRecord,
  setDividends,
  withHighDividend,
} from './dividend-record.ts';
import {
  afterTax,
  dividendsOf,
  dividendTotal,
  isUntaxed,
  type LotDividend,
  lotDividend,
  nextHoldOn,
  nextPaidIn,
  yearlyDividend,
} from './dividend.ts';
import { mergeProducts } from './merge.ts';
import {
  type Asset,
  type Dividend,
  type Lot,
  MAX_DIVIDEND_RECORDS,
  MAX_DIVIDENDS,
  parseProduct,
  type Product,
} from './product.ts';
import { careIdOf, date, gold, stock } from './test-support.ts';

const TODAY = date('2026-12-29');
const dividend = (number: number, part: Partial<Dividend> = {}): Dividend => ({
  ...{ id: careIdOf(number), amount: 45, month: 6, checkedAt: 1 },
  ...part,
});
const paying: Product = {
  ...stock,
  dividends: [dividend(1, { holdUntil: '03-29' }), dividend(2, { month: 12, holdUntil: '09-28' })],
};
function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
}
/** 直したときに渡す形。画面と同じに、いまの予定をそのまま渡す */
const inputs = ({ dividends = [] }: Product): DividendInput[] =>
  dividends.map(({ id, amount, month, holdUntil, notice }) => ({
    ...{ id, amount, month, holdUntil, notice },
  }));
const lotsOf = (product: Product, price?: number): LotDividend[] =>
  heldLots(product).flatMap(
    (lot) => lotDividend(product, lot, lotFigures(product, lot, price), date('2026-12-28')) ?? [],
  );

describe('税引き後の目安', () => {
  const JAPAN: Asset = { type: 'stock-jp', region: '日本' };
  const US: Asset = { type: 'stock-foreign', region: '米国' };
  const WORLD: Asset = { type: 'stock-foreign', region: '世界' };
  it.each<[string, Asset | undefined, string | undefined, number, number]>([
    ['国内の特定口座', JAPAN, 'specific', 22_500, 17_929],
    ['国内の一般口座', JAPAN, 'general', 40_000, 31_874],
    ['区分が分からない', JAPAN, undefined, 40_000, 31_874],
    ['知らない区分', JAPAN, 'nisa-later', 40_000, 31_874],
    ['国内の NISA', JAPAN, 'nisa-growth', 45_000, 45_000],
    ['つみたて', JAPAN, 'nisa-tsumitate', 45_000, 45_000],
    ['前の NISA', JAPAN, 'nisa-old', 45_000, 45_000],
    ['iDeCo', JAPAN, 'ideco', 45_000, 45_000],
    ['米国の特定口座', US, 'specific', 22_000, 15_777],
    ['米国の NISA', US, 'nisa-growth', 22_000, 19_800],
    ['書き方の違う米国', { ...US, region: 'ＵＳＡ' }, 'nisa-growth', 22_000, 19_800],
    ['米国に投資する投資信託', { type: 'fund', region: '米国' }, 'nisa-growth', 100, 100],
    ['ほかの国の税は引かない', WORLD, 'nisa-growth', 22_000, 22_000],
    ['ほかの国の特定口座', WORLD, 'specific', 22_000, 17_530],
    ['0 円', US, 'specific', 0, 0],
    ['1 円', JAPAN, 'specific', 1, 0],
  ])('%s', (_, asset, wrapper, gross, net) => {
    const lot = wrapper === undefined ? {} : { wrapper };
    expect(afterTax(gross, asset, lot)).toBe(net);
    if (gross > 1) expect(isUntaxed(asset, lot)).toBe(gross === net);
  });
});

describe('1 年の配当と利回り', () => {
  it('持ち分ごとに、1 回ずつ円にして足す', () => {
    const [mine, theirs] = lotsOf(paying, 2650);
    expect(mine).toMatchObject({ gross: 90_000, net: 90_000, value: 2_650_000, cost: 2_000_000 });
    expect(theirs).toMatchObject({ gross: 45_000, net: 35_858 });
    expect(yearlyDividend(paying)).toBe(90);
  });

  it('全体の利回りは、合計どうしで割る', () => {
    const total = dividendTotal([
      { yearly: 10, gross: 10, net: 8, value: 100, cost: 1000 },
      { yearly: 90, gross: 90, net: 72, value: 9900, cost: 1000 },
    ]);
    expect(total).toEqual({
      ...{
        yearly: 100,
        gross: 100,
        net: 80,
        onCost: 0.05,
        onValue: 0.01,
        uncosted: 0,
        unvalued: 0,
      },
    });
  });

  it('買値か値段のない持ち分は、その利回りから、配当も一緒に外す', () => {
    const total = dividendTotal([
      { yearly: 10, gross: 10, net: 8, value: undefined, cost: 100 },
      { yearly: 90, gross: 90, net: 72, value: 1000, cost: undefined },
    ]);
    expect(total).toMatchObject({ gross: 100, onCost: 0.1, onValue: 0.09 });
    expect(total).toMatchObject({ uncosted: 1, unvalued: 1 });
    expect(dividendTotal([])).toMatchObject({ gross: 0, onCost: undefined, onValue: undefined });
    const free = { yearly: 10, gross: 10, net: 8, value: 100, cost: 0 };
    expect(dividendTotal([free])).toMatchObject({ onCost: undefined, onValue: 0.1 });
  });

  it('投資信託は、1 万口あたりで計算する', () => {
    const fund: Product = {
      ...paying,
      asset: { type: 'fund' },
      lots: [{ id: careIdOf(1), quantity: 12_345 }],
      dividends: [dividend(1, { amount: 100.5 })],
    };
    expect(lotsOf(fund)[0]?.gross).toBe(124);
  });

  it('範囲を外れた予定と、金には、配当を出さない', () => {
    const broken = [
      ...[{ amount: 0 }, { amount: -1 }, { amount: 1e300 }, { amount: 0.00001 }],
      ...[{ month: 0 }, { month: 13 }, { month: 1.5 }],
    ].map((part, index) => dividend(10 + index, part));
    expect(dividendsOf({ ...paying, dividends: broken })).toEqual([]);
    expect(lotsOf({ ...paying, dividends: broken })).toEqual([]);
    expect(lotsOf({ ...gold, dividends: [dividend(1)] })).toEqual([]);
    const [first] = stock.lots ?? [];
    const lots = [{ ...first, quantity: -1 } as Lot];
    expect(lotsOf({ ...paying, lots })).toEqual([]);
  });

  it('小数の誤差を、1 株の合計に出さない', () => {
    const dividends = [dividend(1, { amount: 0.1 }), dividend(2, { amount: 0.2 })];
    expect(yearlyDividend({ ...paying, dividends })).toBe(0.3);
    expect(yearlyDividend(stock)).toBeUndefined();
  });
});

describe('いつ入るか', () => {
  it('今月の分は、今月に入った額を入れるまで、今月のままにする', () => {
    const june = date('2026-06-20');
    const paid = [{ on: date('2026-06-10') }];
    expect(nextPaidIn({ month: 6 }, [], june)).toBe('2026-06-01');
    expect(nextPaidIn({ month: 6 }, paid, june)).toBe('2027-06-01');
    expect(nextPaidIn({ month: 6 }, [{ on: date('2025-06-10') }], june)).toBe('2026-06-01');
    expect(nextPaidIn({ month: 5 }, [], june)).toBe('2027-05-01');
    expect(nextPaidIn({ month: 12 }, paid, june)).toBe('2026-12-01');
  });

  it('いつまで持つかは、その日まで今年で、過ぎたら来年。2 月 29 日は、うるう年だけ 29 日', () => {
    const next = (holdUntil: string, today: string) => nextHoldOn({ holdUntil }, date(today));
    expect(next('03-29', '2026-03-29')).toBe('2026-03-29');
    expect(next('03-29', '2026-03-30')).toBe('2027-03-29');
    expect(next('02-29', '2027-01-01')).toBe('2027-02-28');
    expect(next('02-29', '2027-03-01')).toBe('2028-02-29');
    for (const wrong of ['02-30', '3-29', '2026-03-29', '', 'x']) {
      expect(next(wrong, '2026-01-01')).toBeUndefined();
    }
  });

  it('期限に出し、毎年くり返す。知らせない・持っていない・手放したものは出さない', () => {
    const shown = (part: Partial<Product>, today = TODAY) =>
      shownDeadlines({ ...paying, ...part }, today);
    expect(shown({})).toMatchObject([
      { item: 'dividend', id: careIdOf(1), dueOn: '2027-03-29', daysLeft: 90, notice: [7] },
      { item: 'dividend', id: careIdOf(2), dueOn: '2027-09-28' },
    ]);
    const [first] = shown({});
    if (!first) throw new Error('期限がない');
    expect(nextDueOn(first, date('2027-03-30'))).toBe('2028-03-29');
    expect(first.name).toContain('6月ごろの配当');
    const silent = (paying.dividends ?? []).map((each) => ({ ...each, notice: [] }));
    expect(shown({ dividends: silent })).toEqual([]);
    expect(shown({ lots: [] })).toEqual([]);
    expect(shown({ lots: [{ id: careIdOf(1), quantity: 0 }] })).toEqual([]);
    expect(shown({ disposedOn: TODAY })).toEqual([]);
    expect(shown({ deletedAt: 1 })).toEqual([]);
    expect(shown({ asset: { type: 'gold' } })).toEqual([]);
  });
});

describe('予定を入れ替える', () => {
  it('足す・直す・消すを 1 回で行い、知らない項目は残す', () => {
    const kept = { ...dividend(1), later: 1 };
    const from = { ...paying, dividends: [kept, dividend(2)] };
    const changed = done(
      setDividends(
        from,
        {
          dividends: [
            { id: careIdOf(1), amount: 50, month: 6 },
            { amount: 10.5, month: 3, holdUntil: '12-29', notice: [] },
          ],
          payoutRatio: 35.5,
        },
        9,
      ),
    );
    expect(changed.dividends).toMatchObject([
      { id: careIdOf(1), amount: 50, later: 1, checkedAt: 9 },
      { amount: 10.5, month: 3, holdUntil: '12-29', notice: [], checkedAt: 9 },
    ]);
    expect(changed.asset?.payoutRatio).toBe(35.5);
    expect(parseProduct(JSON.stringify(changed)).status).toBe('editable');
    const none = done(setDividends(changed, { dividends: [] }, 10));
    expect(none).not.toHaveProperty('dividends');
    expect(none.asset).not.toHaveProperty('payoutRatio');
    expect(none.asset?.profile).toEqual(stock.asset?.profile);
  });

  it('範囲を外れた値・暦にない日・金・上限を断る。前から入っている値は断らない', () => {
    const set = (...dividends: DividendInput[]) => setDividends(paying, { dividends }, 9);
    for (const wrong of [
      ...[
        { amount: 0, month: 6 },
        { amount: Number.NaN, month: 6 },
      ],
      ...[
        { amount: 0.00001, month: 6 },
        { amount: 45, month: 13 },
      ],
      { amount: 45, month: 6, holdUntil: '02-30' },
    ]) {
      expect(set(wrong)).toBe('invalid');
    }
    expect(set({ id: careIdOf(9), amount: 45, month: 6 })).toBe('changed');
    const same = { id: careIdOf(1), amount: 45, month: 6 };
    expect(set(same, same)).toBe('invalid');
    const many = Array.from({ length: MAX_DIVIDENDS + 1 }, () => ({ amount: 1, month: 1 }));
    expect(set(...many)).toBe('too-many');
    expect(setDividends(gold, { dividends: [] }, 9)).toBe('invalid');
    expect(setDividends(paying, { dividends: [], payoutRatio: -1 }, 9)).toBe('invalid');
    const broken = {
      ...paying,
      dividends: [dividend(1, { amount: -1, month: 0, holdUntil: 'x' })],
    };
    expect(done(setDividends(broken, { dividends: inputs(broken) }, 9)).dividends).toMatchObject([
      { amount: -1, month: 0, holdUntil: 'x' },
    ]);
  });

  it('同じ月が 2 回あっても、消した予定があっても、ID は重ならない', () => {
    const twice = [
      { amount: 1, month: 6 },
      { amount: 2, month: 6 },
    ];
    const first = done(setDividends(stock, { dividends: twice }, 9));
    const again = done(setDividends(first, { dividends: twice }, 10));
    const ids = [first, again].flatMap(({ dividends = [] }) => dividends.map(({ id }) => id));
    expect(new Set(ids).size).toBe(4);
  });
});

describe('入った額', () => {
  const record = (number: number, on: string) => ({
    id: careIdOf(number),
    on: date(on),
    amount: 42,
  });

  it('足して直して消せる。最後の 1 つを消すと、項目ごとなくなる', () => {
    const added = done(addDividendRecord(paying, { ...record(1, '2026-12-04'), received: 9 }, 9));
    expect(added.dividendLog).toEqual([{ ...record(1, '2026-12-04'), received: 9 }]);
    expect(addDividendRecord(added, record(1, '2026-12-05'), 9)).toBe('changed');
    const edited = done(replaceDividendRecord(added, record(1, '2026-12-05'), 9));
    expect(edited.dividendLog).toEqual([record(1, '2026-12-05')]);
    expect(replaceDividendRecord(added, record(2, '2026-12-05'), 9)).toBe('changed');
    expect(removeDividendRecord(edited, careIdOf(1), 9)).not.toHaveProperty('dividendLog');
    expect(addDividendRecord(gold, record(1, '2026-12-04'), 9)).toBe('invalid');
    expect(addDividendRecord(paying, { ...record(1, '2026-12-04'), received: 1.5 }, 9)).toBe(
      'invalid',
    );
  });

  it('いっぱいなら、いちばん古いものを外す。どれよりも古いものは足せない', () => {
    const dividendLog = Array.from({ length: MAX_DIVIDEND_RECORDS }, (_, index) =>
      record(100 + index, `20${String(10 + (index % 15))}-06-10`),
    );
    const full = { ...paying, dividendLog };
    const added = done(addDividendRecord(full, record(1, '2026-12-04'), 9));
    expect(added.dividendLog).toHaveLength(MAX_DIVIDEND_RECORDS);
    expect(added.dividendLog?.some(({ id }) => id === careIdOf(100))).toBe(false);
    expect(addDividendRecord(full, record(1, '2001-01-01'), 9)).toBe('too-old');
  });
});

it('高配当の印は、付けて外せる。変わらなければ同じものを返し、金には付かない', () => {
  const high = done(withHighDividend(paying, true, 9));
  expect(high.asset?.highDividend).toBe(true);
  expect(withHighDividend(high, true, 10)).toBe(high);
  expect(done(withHighDividend(high, false, 9)).asset).toEqual(paying.asset);
  expect(withHighDividend(gold, true, 9)).toBe('invalid');
  // 銘柄の種類を直しても、印と配当性向は残る
  const edited = done(withAsset(high, { type: 'stock-jp', sector: '銀行業' }, 9));
  expect(edited.asset?.highDividend).toBe(true);
});

it('配当だけが入っていても、単位の違う種類には替えられない', () => {
  const { dividends = [] } = paying;
  expect(canChangeType({ asset: { type: 'stock-jp' }, dividends }, 'stock-foreign')).toBe(true);
  expect(canChangeType({ asset: { type: 'stock-jp' }, dividends }, 'fund')).toBe(false);
  const dividendLog = [{ id: careIdOf(1), on: TODAY, amount: 1 }];
  expect(canChangeType({ asset: { type: 'stock-jp' }, dividendLog }, 'gold')).toBe(false);
  // 重なりで金になったものは、戻せる
  expect(canChangeType({ asset: { type: 'gold' }, dividends, dividendLog }, 'stock-jp')).toBe(true);
});

describe('2 台の重なり', () => {
  const merge = (base: Product, mine: Product, theirs: Product) =>
    mergeProducts({ base, mine, theirs });
  const plan = [
    { amount: 45, month: 6 },
    { amount: 45, month: 12 },
  ];

  it('同じ予定を 2 台で入れても、2 倍にならない', () => {
    const merged = merge(
      stock,
      done(setDividends(stock, { dividends: plan }, 2000)),
      done(setDividends(stock, { dividends: plan }, 3000)),
    );
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(yearlyDividend(merged.product)).toBe(90);
    expect(merged.product.dividends?.map(({ checkedAt }) => checkedAt)).toEqual([3000, 3000]);
  });

  it('確かめた時刻だけが違えば、どちらの端末でまとめても、後で確かめたほうを残す', () => {
    const base = done(setDividends(stock, { dividends: plan }, 1000));
    const checked = (checkedAt: number): Product => ({
      ...base,
      dividends: (base.dividends ?? []).map((each) => ({ ...each, checkedAt })),
    });
    for (const [mine, theirs] of [
      [checked(2000), checked(3000)],
      [checked(3000), checked(2000)],
      [checked(3000), base],
    ] as const) {
      const merged = merge(base, mine, theirs);
      if (merged.status !== 'merged') throw new Error(merged.status);
      expect(merged.product.dividends?.map(({ checkedAt }) => checkedAt)).toEqual([3000, 3000]);
    }
  });

  it.each(['dividendsCheckedAt', 'benefitsCheckedAt', 'rateCheckedAt'] as const)(
    '資産の確かめた時刻 (%s) だけが違えば、後で確かめたほうを残す',
    (key) => {
      const checked = (at: number): Product => ({
        ...stock,
        asset: { type: 'stock-jp', ...stock.asset, [key]: at },
      });
      for (const [mine, theirs] of [
        [checked(2000), checked(3000)],
        [checked(3000), checked(2000)],
      ] as const) {
        expect(merge(checked(1000), mine, theirs)).toMatchObject({
          status: 'merged',
          product: { asset: { [key]: 3000 } },
        });
      }
    },
  );

  it('片方が確かめ直しただけなら、もう片方が直した額を、聞かずに残す', () => {
    const base = done(setDividends(stock, { dividends: plan }, 1000));
    const [first, ...others] = base.dividends ?? [];
    if (!first) throw new Error('予定がない');
    const edited = { ...base, dividends: [{ ...first, amount: 50, checkedAt: 2000 }, ...others] };
    const checked = {
      ...base,
      dividends: [first, ...others].map((each) => ({ ...each, checkedAt: 3000 })),
    };
    for (const [mine, theirs] of [
      [edited, checked],
      [checked, edited],
    ] as const) {
      const merged = merge(base, mine, theirs);
      if (merged.status !== 'merged') throw new Error(JSON.stringify(merged));
      expect(merged.product.dividends?.[0]).toEqual({ ...first, amount: 50, checkedAt: 2000 });
    }
  });

  it('違う回を直したら両方残り、同じ回を直したら選んでもらう', () => {
    const edit = (index: number, amount: number, now: number) =>
      done(
        setDividends(
          paying,
          {
            dividends: inputs(paying).map((each, at) =>
              at === index ? { ...each, amount } : each,
            ),
          },
          now,
        ),
      );
    const merged = merge(paying, edit(0, 50, 2000), edit(1, 60, 3000));
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(merged.product.dividends?.map(({ amount }) => amount)).toEqual([50, 60]);
    expect(merge(paying, edit(0, 50, 2000), edit(0, 60, 3000))).toMatchObject({
      status: 'conflicted',
      conflicts: [{ item: 'dividend', key: `dividend:${careIdOf(1)}` }],
    });
  });

  it('片方が消し、片方が確かめただけなら、消したままにする', () => {
    const removed = done(setDividends(paying, { dividends: inputs(paying).slice(0, 1) }, 2000));
    const checked = done(setDividends(paying, { dividends: inputs(paying) }, 3000));
    for (const [mine, theirs] of [
      [removed, checked],
      [checked, removed],
    ] as const) {
      const merged = merge(paying, mine, theirs);
      if (merged.status !== 'merged') throw new Error(merged.status);
      expect(merged.product.dividends).toHaveLength(1);
    }
  });

  it('入った額は両方残り、上限を超えたら、どちらの端末でも同じ古いものを外す', () => {
    const dividendLog = Array.from({ length: MAX_DIVIDEND_RECORDS - 1 }, (_, index) => ({
      ...{ id: careIdOf(100 + index), on: date(`20${String(10 + (index % 15))}-06-10`), amount: 1 },
    }));
    const from = { ...paying, dividendLog };
    const add = (number: number, on: string) =>
      done(addDividendRecord(from, { id: careIdOf(number), on: date(on), amount: 42 }, 2000));
    const [one, other] = [add(1, '2026-06-10'), add(2, '2026-12-04')];
    const results = [merge(from, one, other), merge(from, other, one)].map((merged) => {
      if (merged.status !== 'merged') throw new Error(merged.status);
      return (merged.product.dividendLog ?? []).map(({ id }) => id).sort();
    });
    expect(results[0]).toHaveLength(MAX_DIVIDEND_RECORDS);
    expect(results[0]).toEqual(results[1]);
    expect(results[0]).toEqual(expect.arrayContaining([careIdOf(1), careIdOf(2)]));
  });

  it('片方が種類を投資信託に替え、片方が配当を足したら、種類を選んでもらう', () => {
    const empty = { ...stock, lots: [], quotes: [] };
    const mine = done(withAsset(empty, { type: 'fund' }, 2000));
    const theirs = done(setDividends(empty, { dividends: plan }, 3000));
    expect(merge(empty, mine, theirs)).toMatchObject({
      status: 'conflicted',
      conflicts: [{ item: 'asset' }],
    });
  });
});

describe('読むとき', () => {
  it('公開済みの版で直しても、配当が消えない', () => {
    const from = {
      ...paying,
      asset: { ...paying.asset, highDividend: true, payoutRatio: 35 },
      dividendLog: [{ id: careIdOf(1), on: TODAY, amount: 42, received: 1, later: 1 }],
    };
    const read = parsePrevious(JSON.stringify(from));
    if (read.status !== 'editable') throw new Error(read.status);
    expect(parseProduct(JSON.stringify({ ...read.product, name: '新しい名前' }))).toEqual({
      ...{ status: 'editable', product: { ...from, name: '新しい名前' } },
    });
  });

  it('型・日付・ID の違うものは読まない。範囲を外れた値は読む', () => {
    const status = (part: object) => parseProduct(JSON.stringify({ ...stock, ...part })).status;
    for (const wrong of [
      { dividends: [dividend(1), dividend(1)] },
      { dividends: [{ ...dividend(1), amount: '45' }] },
      { dividends: [{ ...dividend(1), id: 'x' }] },
      { dividends: [{ ...dividend(1), notice: ['7'] }] },
      { dividendLog: [{ id: careIdOf(1), on: '2026-02-30', amount: 1 }] },
      { asset: { type: 'stock-jp', highDividend: 'yes' } },
    ]) {
      expect(status(wrong)).toBe('invalid');
    }
    expect(status({ dividends: [dividend(1, { amount: -1, month: 99, holdUntil: 'x' })] })).toBe(
      'editable',
    );
  });

  it('エージェントが入れた配当は、直した回だけが、確かめたことになる', () => {
    const marked = addedByAgent(paying, 'お手伝い', 1);
    expect(uncheckedItems(marked)).toContain(`dividend:${careIdOf(1)}`);
    const high = done(withHighDividend(marked, true, 9));
    expect(uncheckedItems(high)).toContain('asset');
    const saved = done(setDividends(marked, { dividends: inputs(marked) }, 9));
    expect(uncheckedItems(saved).filter((key) => key.startsWith('dividend'))).toEqual([]);
  });
});
