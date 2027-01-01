// 配当の、月ごとの棒 (docs/assets.md の「月ごとの棒」)。中身もレートも架空のもの
import type {
  Asset,
  Benefit,
  CalendarDate,
  Dividend,
  DividendRecord,
  Lot,
  Product,
} from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { describe, expect, it } from 'vitest';
import { keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import {
  dividendYear,
  dividendYears,
  listPaid,
  yenOf,
} from '../src/contexts/library/application/dividend-year.ts';
import {
  benefitsOfRows,
  comingMonths,
  dividendRows,
  totalOfRows,
} from '../src/contexts/library/application/dividends.ts';
import type { AssetFilter, Holder } from '../src/contexts/library/application/ports.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { shortYen } from '../src/contexts/library/ui/dividend-months.tsx';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-06-15');
const RATES: readonly UsdRate[] = [
  { on: day('2026-03-02'), sen: 15_000 },
  { on: day('2026-04-30'), sen: 15_000 },
  { on: day('2026-06-12'), sen: 16_000 },
];
let count = 0;
const nextId = () => String((count += 1)).padStart(12, '0');
const lot = (holder: string, quantity: number, part: Partial<Lot> = {}): Lot => ({
  ...{ id: nextId(), quantity, holder, wrapper: 'nisa-growth' },
  ...part,
});
const pay = (month: number, amount = 10, holdUntil?: string): Dividend => ({
  ...{ id: nextId(), amount, month, checkedAt: 1 },
  ...(holdUntil !== undefined && { holdUntil }),
});
const paid = (on: string, received?: number, amount = 10): DividendRecord => ({
  ...{ id: nextId(), on: day(on), amount },
  ...(received !== undefined && { received }),
});
const benefit = (part: Partial<Benefit>): Benefit => ({
  ...{ id: nextId(), name: '買い物券', kind: 'amount', months: [3, 9] },
  steps: [{ quantity: 100, value: 1000 }],
  ...part,
});
const entry = (name: string, part: Partial<Product>, asset: Partial<Asset> = {}): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, asset: { type: 'stock-jp', ...asset } },
    ...{ warranties: [], documents: [], editedAt: 1 },
    ...part,
  },
});

function yearOf(
  entries: readonly ProductEntry[],
  {
    year = 2026,
    chosen = [],
    filter = {},
    today = TODAY,
    stacks = true,
  }: {
    year?: number;
    chosen?: readonly Holder[];
    filter?: AssetFilter;
    today?: CalendarDate;
    stacks?: boolean;
  } = {},
) {
  const keeps = keeperOf({ filter, query: '' });
  const rows = dividendRows(listAssets(entries, chosen, today, false, RATES, keeps));
  const records = listPaid(entries, chosen, today, RATES, keeps);
  return { ...dividendYear(rows, records, year, today, stacks), rows, records };
}
type Shown = ReturnType<typeof yearOf>;
/** 0 でない月だけ */
const monthsOf = ({ months }: Shown, name: 'paid' | 'planned' | 'benefit') =>
  Object.fromEntries(months.flatMap((each) => (each[name] ? [[each.month, each[name]]] : [])));
/** 記録がなく、予定から計算したもの */
const assumedIn = ({ assumed }: Shown) =>
  assumed.map((each) => `${each.on} ${each.entry.id} ${String(yenOf(each))}`);

describe('実績と予想', () => {
  const PLANS = [pay(3), pay(6), pay(9)];

  it('入った額は記録の月に、これからの額は予定の月に置く。過ぎた月の予定は、記録がなければ、予定の額で実績に入れる', () => {
    const shown = yearOf([
      entry('ほしぞら食品', { lots: [lot('はると', 100)], dividends: PLANS }),
      entry('みどり銀行', {
        ...{ lots: [lot('はると', 100)], dividends: PLANS },
        dividendLog: [paid('2026-03-10', 900), paid('2025-09-10', 800)],
      }),
    ]);
    expect(monthsOf(shown, 'paid')).toEqual({ 3: 1900 });
    expect(monthsOf(shown, 'planned')).toEqual({ 6: 2000, 9: 2000 });
    expect(assumedIn(shown)).toEqual(['2026-03-31 ほしぞら食品 1000']);
    expect(shown).toMatchObject({ assumedYen: 1000, computed: 0 });
    expect(shown.months.flatMap(({ month, isAbout }) => (isAbout ? [month] : []))).toEqual([3]);
    expect(shown.total).toMatchObject({ paid: 1900, planned: 4000, total: 5900 });
  });

  it('今月もう入っていれば、その銘柄の今月の予定は数えない', () => {
    const shown = yearOf([
      entry('ほしぞら食品', {
        ...{ lots: [lot('はると', 100)], dividends: PLANS },
        dividendLog: [paid('2026-06-10', 990)],
      }),
    ]);
    expect(monthsOf(shown, 'paid')).toEqual({ 3: 1000, 6: 990 });
    expect(monthsOf(shown, 'planned')).toEqual({ 9: 1000 });
  });

  it('来年はどの月の予定も出し、過ぎた年は記録だけを出す', () => {
    const entries = [
      entry('ほしぞら食品', {
        ...{ lots: [lot('はると', 100)], dividends: PLANS, benefits: [benefit({})] },
        dividendLog: [paid('2024-12-10', 700)],
      }),
    ];
    const next = yearOf(entries, { year: 2027 });
    expect(monthsOf(next, 'planned')).toEqual({ 3: 1000, 6: 1000, 9: 1000 });
    expect(monthsOf(next, 'benefit')).toEqual({ 3: 1000, 9: 1000 });
    const before = yearOf(entries, { year: 2024 });
    expect(before).toMatchObject({ isPlanned: false, isStacked: false, undated: 0 });
    expect(before.total).toEqual({ paid: 700, planned: 0, benefit: 0, total: 700 });
    expect(assumedIn(before)).toEqual([]);
    expect(dividendYears(before.records, TODAY)).toEqual([2024, 2025, 2026, 2027]);
    expect(dividendYears([], TODAY)).toEqual([2026, 2027]);
  });

  it('債券の、満期の後の利子は出さない', () => {
    const bond = entry(
      'こもれび社債',
      { lots: [lot('はると', 1_000_000, { wrapper: 'specific' })] },
      {
        type: 'bond',
        bond: { rate: 1200, months: [3, 9], maturesOn: day('2027-03-20') },
      },
    );
    const now = yearOf([bond]);
    expect(Object.keys(monthsOf(now, 'planned'))).toEqual(['9']);
    expect(Object.keys(monthsOf(yearOf([bond], { year: 2027 }), 'planned'))).toEqual(['3']);
  });

  it('もらえる日より後に買った分は、実績に入れない', () => {
    const lots = [
      lot('はると', 100, { boughtOn: day('2026-04-10') }),
      lot('みお', 200, { boughtOn: day('2026-03-20') }),
    ];
    const entries = [entry('ほしぞら食品', { lots, dividends: [pay(5, 10, '03-27')] })];
    expect(assumedIn(yearOf(entries))).toEqual(['2026-05-31 ほしぞら食品 2000']);
    const mine = yearOf(entries, { chosen: ['はると'] });
    expect(mine.total.paid).toBe(0);
    expect(mine.missing).toEqual({ count: [], rate: [], share: [], past: [] });
  });

  it('前後の月に入っていれば、二重に数えない。その月に別の予定があれば、そちらの分とみなす', () => {
    const of = (dividends: Dividend[]) =>
      monthsOf(
        yearOf([
          entry('みどり銀行', {
            ...{ lots: [lot('はると', 100)], dividends },
            dividendLog: [paid('2026-05-01', 900)],
          }),
        ]),
        'paid',
      );
    expect(of([pay(4)])).toEqual({ 5: 900 });
    expect(of([pay(4), pay(5)])).toEqual({ 4: 1000, 5: 900 });
  });

  it('今月の分は予想のままで、月が替わると実績になり、次の年まで残って、その次の年に消える', () => {
    const entries = [entry('ほしぞら食品', { lots: [lot('はると', 100)], dividends: [pay(6)] })];
    const at = (today: string, year = 2026) => {
      const { total, missing, records } = yearOf(entries, { today: day(today), year });
      return [
        total.paid,
        total.planned,
        missing.past.length,
        dividendYears(records, day(today))[0],
      ];
    };
    expect(at('2026-06-30')).toEqual([0, 1000, 0, 2025]);
    expect(at('2026-07-01')).toEqual([1000, 0, 0, 2025]);
    expect(at('2027-01-01')).toEqual([1000, 0, 0, 2026]);
    expect(at('2027-12-31')).toEqual([1000, 0, 0, 2026]);
    expect(at('2028-01-01')).toEqual([0, 0, 1, 2027]);
  });

  it('もらえる日の後に手放したものと売り切ったものは入れ、前に手放したものは入れない', () => {
    const lots = [lot('はると', 100)];
    const sold = {
      ...{ id: nextId(), lotId: lots[0]?.id ?? '', on: day('2026-04-01'), kind: 'sell' },
      quantity: 100,
    };
    const dividends = [pay(5, 10, '03-27')];
    const shown = yearOf([
      entry('後で手放した株', { lots, dividends, disposedOn: day('2026-04-01') }),
      entry('売り切った株', { lots, dividends, trades: [sold] }),
      entry('前に手放した株', { lots, dividends, disposedOn: day('2026-03-01') }),
      entry('捨てた株', { lots, dividends, deletedAt: 1 }),
    ]);
    expect(assumedIn(shown)).toEqual([
      '2026-05-31 後で手放した株 1000',
      '2026-05-31 売り切った株 1000',
    ]);
  });

  it('記録のない予定も、株数を戻せないか、レートが分からなければ、数だけを返す', () => {
    const lots = [lot('はると', 100)];
    const adjust = {
      ...{ id: nextId(), lotId: lots[0]?.id ?? '', on: day('2026-05-01'), kind: 'adjust' },
      quantity: 300,
    };
    const usd = { type: 'stock-foreign', currency: 'usd', region: '米国' } as const;
    const shown = yearOf([
      entry('ほしぞら食品', { lots, trades: [adjust], dividends: [pay(3)] }),
      entry('Hoshi Foods', { lots, dividends: [pay(1, 0.5), pay(4, 0.5)] }, usd),
    ]);
    expect(shown.missing).toMatchObject({ count: [{}], rate: [{}], share: [], past: [] });
    // 50 ドル × 150 円から、10 % を引く
    expect(monthsOf(shown, 'paid')).toEqual({ 4: 6750 });
  });

  it('先の日付の記録は、まだ入った額にしない', () => {
    const dividendLog = [paid('2026-06-16', 500)];
    const shown = yearOf([entry('ほしぞら食品', { lots: [lot('はると', 100)], dividendLog })]);
    expect(shown.total.paid).toBe(0);
  });
});

describe('実績に入れる額', () => {
  it('手放したものと、売り切ったものの記録も入れ、ゴミ箱のものは入れない', () => {
    const lots = [lot('はると', 100)];
    const sold = {
      ...{ id: nextId(), lotId: lots[0]?.id ?? '', on: day('2026-04-01'), kind: 'sell' },
      quantity: 100,
    };
    const dividendLog = [paid('2026-03-10', 500)];
    const shown = yearOf([
      entry('手放した株', { lots, dividendLog, disposedOn: day('2026-04-01') }),
      entry('売り切った株', { lots, dividendLog, trades: [sold] }),
      entry('捨てた株', { lots, dividendLog, deletedAt: 1 }),
    ]);
    expect(shown.rows).toEqual([]);
    expect(monthsOf(shown, 'paid')).toEqual({ 3: 1000 });
  });

  it('手取りがなければ、もらえる日の株数で計算し、計算した額と分かるようにする', () => {
    const shown = yearOf([
      entry('ほしぞら食品', {
        lots: [lot('はると', 100), lot('みお', 100, { boughtOn: day('2026-01-20') })],
        dividends: [pay(3, 10, '12-28')],
        dividendLog: [paid('2026-03-10')],
      }),
      entry('みどり銀行', { lots: [lot('はると', 100)], dividendLog: [paid('2026-05-10', 300)] }),
    ]);
    expect(shown).toMatchObject({ computed: 1000, isShared: false, total: { paid: 1300 } });
    expect(shown.months.map(({ isAbout }) => isAbout).indexOf(true)).toBe(2);
    expect(shown.months.filter(({ isAbout }) => isAbout)).toHaveLength(1);
  });

  it('株数を戻せないものは、いまの株数で代えず、数だけを返す', () => {
    const lots = [lot('はると', 100)];
    const adjust = {
      ...{ id: nextId(), lotId: lots[0]?.id ?? '', on: day('2026-05-01'), kind: 'adjust' },
      quantity: 300,
    };
    const shown = yearOf([
      entry('ほしぞら食品', { lots, trades: [adjust], dividendLog: [paid('2026-03-10')] }),
      // 持ち分を消していれば、だれも持っていない
      entry('みどり銀行', { dividendLog: [paid('2026-03-10')] }),
    ]);
    expect(shown).toMatchObject({ computed: 0, total: { paid: 0 }, missing: { count: [{}, {}] } });
  });

  it('ドルは、入った日のレートで円にし、レートがなければ数だけを返す', () => {
    const lots = [lot('はると', 100)];
    const asset: Partial<Asset> = { type: 'stock-foreign', currency: 'usd' };
    const dividendLog = [paid('2026-03-04', 12.5), paid('2026-01-04', 12.5), paid('2026-06-14')];
    const shown = yearOf([entry('あおぞら海外', { lots, dividendLog }, asset)]);
    expect(monthsOf(shown, 'paid')).toEqual({ 3: 1875, 6: 160_000 });
    expect(shown).toMatchObject({ missing: { rate: [{}] }, hasDollars: true });
    // その日に持っていなかった人の分なら、レートの分からない件数にも入れない
    const late = lot('みお', 100, { boughtOn: day('2026-05-01') });
    const mio = yearOf([entry('あおぞら海外', { lots: [...lots, late], dividendLog }, asset)], {
      chosen: ['みお'],
    });
    expect(mio).toMatchObject({ missing: { rate: [] }, total: { paid: 160_000 } });
  });
});

describe('しぼったとき', () => {
  const SHARED = entry('ほしぞら食品', {
    lots: [
      lot('はると', 100),
      lot('みお', 200),
      lot('みお', 700, { boughtOn: day('2026-05-01'), wrapper: 'specific' }),
    ],
    dividendLog: [paid('2026-03-10', 1000), paid('2026-02-10')],
  });

  it('手取りは、もらえる日の持ち分の割合で分け、計算した額は、その人の分だけにする', () => {
    const haruto = yearOf([SHARED], { chosen: ['はると'] });
    expect(monthsOf(haruto, 'paid')).toEqual({ 2: 1000, 3: 333 });
    expect(haruto).toMatchObject({ isShared: true, computed: 1000 });
    const mio = yearOf([SHARED], { chosen: ['みお'] });
    expect(monthsOf(mio, 'paid')).toEqual({ 2: 2000, 3: 667 });
    // みんなの分は、記録のまま
    expect(yearOf([SHARED])).toMatchObject({ isShared: false, total: { paid: 4000 } });
  });

  it('口座の条件でも同じ。その日に持っていなかった分だけなら、入れない', () => {
    const shown = yearOf([SHARED], { filter: { wrapper: ['NISA でない口座'] } });
    expect(shown.rows).toHaveLength(1);
    expect(shown.records).toEqual([]);
    expect(yearOf([SHARED], { chosen: ['そら'] }).records).toEqual([]);
  });

  it('分けられなければ、全部の額にも 0 円にもせず、数だけを返す', () => {
    const [first, second] = SHARED.product.lots ?? [];
    const adjust = {
      ...{ id: nextId(), lotId: second?.id ?? '', on: day('2026-05-10'), kind: 'adjust' },
      quantity: 900,
    };
    const broken = entry('ほしぞら食品', {
      ...{ lots: [first, second].flatMap((each) => each ?? []), trades: [adjust] },
      dividendLog: [paid('2026-03-10', 1000), paid('2026-02-10')],
    });
    const haruto = yearOf([broken], { chosen: ['はると'] });
    // 計算した額は、ほかの人の数が分からなくても出せる
    expect(haruto).toMatchObject({ total: { paid: 1000 }, missing: { share: [{}], count: [] } });
    const mio = yearOf([broken], { chosen: ['みお'] });
    expect(mio).toMatchObject({ total: { paid: 0 }, missing: { share: [{}], count: [{}] } });
  });
});

it('記録がいくつあっても、売買を当て直すのは、持ち分ごとに 1 回だけ', () => {
  let reads = 0;
  const lots = [lot('はると', 100), lot('みお', 100)];
  const trade = {
    ...{ id: nextId(), lotId: lots[0]?.id ?? '', on: day('2020-01-05'), kind: 'buy' },
    get quantity() {
      reads += 1;
      return 1;
    },
  };
  const readsFor = (records: number) => {
    reads = 0;
    const dividendLog = Array.from({ length: records }, () => paid('2026-03-10'));
    const found = listPaid(
      [entry('ほしぞら食品', { lots, trades: [trade], dividendLog })],
      ...([[], TODAY, RATES, () => true] as const),
    );
    expect(found).toHaveLength(records);
    return reads;
  };
  expect(readsFor(40)).toBe(readsFor(1));
});

describe('優待', () => {
  const GIVEN = entry('ほしぞら食品', {
    lots: [lot('はると', 100), lot('はると', 200, { wrapper: 'specific' })],
    benefits: [
      benefit({ months: [3, 9, 3] }),
      benefit({ name: '割引券', kind: 'yearly', steps: [{ quantity: 1, value: 700 }] }),
      benefit({ name: 'お楽しみの品', steps: [{ quantity: 1 }] }),
    ],
  });

  it('権利が決まる月に置き、月の決まらない割引は別に返す', () => {
    const shown = yearOf([GIVEN]);
    expect(monthsOf(shown, 'benefit')).toEqual({ 3: 1000, 9: 1000 });
    expect(shown).toMatchObject({ undated: 700, unpriced: [{}], total: { total: 2000 } });
  });

  it('積まなければ、どこにも入れない', () => {
    const shown = yearOf([GIVEN], { stacks: false });
    expect(shown).toMatchObject({ undated: 0, unpriced: [], total: { benefit: 0, total: 0 } });
  });
});

it('どの日に見ても、どうしぼっても、月ごとの額を足すと年の合計に合う', () => {
  const everyMonth = Array.from({ length: 12 }, (_, index) => pay(index + 1, 7.77));
  const entries = ['い', 'ろ', 'は'].map((name, index) =>
    entry(name, {
      lots: [
        lot('はると', 101 + index, { wrapper: 'specific' }),
        lot('みお', 333),
        lot('みお', 77, { wrapper: 'specific' }),
      ],
      ...{ dividends: everyMonth.filter(({ month }) => month % (index + 1) === 0) },
      dividendLog: [paid('2026-01-10', 1001), paid('2026-02-20', 777), paid('2026-02-21')],
      benefits: [
        benefit({ months: [1, 5, 9], steps: [{ quantity: 50, value: 1003 }] }),
        benefit({ kind: 'yearly', steps: [{ quantity: 1, value: 501 }] }),
      ],
    }),
  );
  const sum = (values: readonly number[]) => values.reduce((all, each) => all + each, 0);
  for (const today of ['2026-01-05', '2026-02-20', '2026-06-15', '2026-12-31'].map(day)) {
    const parts = [
      { chosen: ['はると'] },
      { chosen: ['みお'], filter: { wrapper: ['NISA でない口座'] } },
      { chosen: ['みお'], filter: { wrapper: ['NISA'] } },
      {},
    ].map((part) => {
      const [now, next] = [2026, 2027].map((year) => yearOf(entries, { ...part, year, today }));
      if (!now || !next) throw new Error('no year');
      for (const shown of [now, next]) {
        for (const name of ['paid', 'planned', 'benefit', 'total'] as const) {
          expect(sum(shown.months.map((each) => each[name]))).toBe(shown.total[name]);
        }
        expect(shown.total.benefit + shown.undated).toBe(benefitsOfRows(shown.rows).yen);
      }
      expect(next.total.planned).toBe(totalOfRows(next.rows).net);
      // 「入る予定」の一覧の、今年の分と同じ
      const coming = comingMonths(now.rows, today, false);
      expect(now.total.planned).toBe(
        sum(coming.filter(({ month }) => month < '2027').map(({ net }) => net)),
      );
      return now;
    });
    // 分けた分を足すと、しぼらないときの額になる
    const whole = parts.pop();
    expect(sum(parts.map(({ total }) => total.paid))).toBe(whole?.total.paid);
    expect(sum(parts.map(({ total }) => total.planned))).toBe(whole?.total.planned);
  }
});

it.each([
  [999, '999'],
  [1000, '0.1万'],
  [3210, '0.3万'],
  [10_000, '1万'],
  [12_345, '1.2万'],
  [99_499, '9.9万'],
  [99_500, '10万'],
  [354_000, '35万'],
  [9_994_999, '999万'],
  [9_995_000, '0.1億'],
  [123_000_000, '1.2億'],
])('%i 円は、棒の上では「%s」', (yen, text) => {
  expect(shortYen(yen).join('')).toBe(text);
});
