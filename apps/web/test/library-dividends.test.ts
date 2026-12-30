// 配当の予定・利回りの一覧・入力 (docs/assets.md の A-3)。中身は架空のもの
import {
  addedByAgent,
  type Asset,
  type CalendarDate,
  type Dividend,
  type Lot,
  type Product,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import {
  holdText,
  parseHold,
  planFields,
  recordFields,
  roundChoices,
  seenDividends,
  toDividendRecord,
  toPlan,
  withRound,
  withRounds,
} from '../src/contexts/library/application/dividend-input.ts';
import {
  comingMonths,
  dividendRows,
  highChoices,
  listHolds,
  listYields,
  monthlyNets,
  nextDividend,
  shareRows,
  totalOfRows,
} from '../src/contexts/library/application/dividends.ts';
import { createEntries } from '../src/contexts/library/application/entries.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { hasNotice, listDeadlines } from '../src/contexts/library/application/lists.ts';
import type { Holder } from '../src/contexts/library/application/ports.ts';
import type { ProductEntry, VaultChoice } from '../src/contexts/library/index.ts';
import { showsAmount, sideText, uncheckedText } from '../src/contexts/library/ui/messages.ts';
import {
  dividendPath,
  DIVIDENDS_PATH,
  HIGH_DIVIDENDS_PATH,
  isForm,
  routeOf,
  YIELDS_PATH,
} from '../src/contexts/library/ui/navigation.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
let count = 0;
const nextId = () => String((count += 1)).padStart(12, '0');
const lot = (holder: string | null, quantity: number, part: Partial<Lot> = {}): Lot => ({
  ...{ id: nextId(), quantity },
  ...(holder !== null && { holder }),
  ...part,
});
const pay = (amount: number, month: number, holdUntil?: string): Dividend => ({
  ...{ id: nextId(), amount, month, checkedAt: 1 },
  ...(holdUntil !== undefined && { holdUntil }),
});
const entry = (name: string, asset: Partial<Asset>, part: Partial<Product>): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, asset: { type: 'stock-jp', ...asset } },
    ...{ warranties: [], documents: [], editedAt: 1 },
    ...part,
  },
});
const quotes = (price: number) => [{ on: day('2026-12-28'), price, checkedAt: 1 }];

// 画面案と同じ組み合わせ
const CAR = entry(
  'あおぞら自動車',
  { highDividend: true },
  {
    lots: [
      lot('はると', 1000, { cost: 2000, wrapper: 'nisa-growth' }),
      lot('みお', 500, { cost: 2400, wrapper: 'specific' }),
    ],
    quotes: quotes(2650),
    dividends: [pay(45, 6, '03-29'), pay(45, 12, '09-28')],
  },
);
const BANK = entry(
  'みどり銀行',
  { highDividend: true },
  {
    lots: [lot('はると', 1000, { cost: 1100, wrapper: 'specific' })],
    quotes: quotes(1900),
    dividends: [pay(40, 6, '03-29'), pay(40, 12)],
  },
);
const ETF = entry(
  '米国高配当株 ETF',
  { type: 'stock-foreign', region: '米国', highDividend: true },
  {
    lots: [lot('はると', 200, { cost: 9800, wrapper: 'specific' })],
    quotes: quotes(12_600),
    dividends: [3, 6, 9, 12].map((month) => pay(110, month)),
  },
);
const FOOD = entry(
  'ほしぞら食品',
  {},
  {
    lots: [lot('みお', 1000, { cost: 1300, wrapper: 'specific' })],
    quotes: quotes(1480),
    dividends: [pay(30, 6, '03-29')],
  },
);
const FUND = entry('世界の投資信託', { type: 'fund' }, { lots: [lot('そら', 10_000)] });
const GOLD = entry('金地金', { type: 'gold' }, { lots: [lot('はると', 1, { weight: 100 })] });
const ALL = [FUND, FOOD, ETF, GOLD, BANK, CAR];
const rowsOf = (chosen: readonly Holder[] = [], entries = ALL, isHidden = false) =>
  dividendRows(listAssets(entries, chosen, TODAY, isHidden, []));
const names = (rows: readonly { readonly entry: ProductEntry }[]) =>
  rows.map(({ entry }) => entry.id);

describe('合計と、だれの分', () => {
  it('画面案の額と合う', () => {
    expect(totalOfRows(rowsOf())).toMatchObject({ gross: 333_000, net: 276_619 });
    const { total } = listYields(rowsOf(), 'high');
    expect(total.gross).toBe(303_000);
    expect(total.onCost).toBeCloseTo(303_000 / 6_260_000, 12);
    expect(total.onValue).toBeCloseTo(303_000 / 8_395_000, 12);
  });

  it('何人を選んでも、配当と利回りが、その人たちの持ち分だけの計算と合う', () => {
    const people: Holder[] = ['はると', 'みお', 'そら'];
    const lots = (holder: Holder) =>
      ALL.flatMap((each) =>
        rowsOf([], [each]).flatMap((row) =>
          row.lots.filter((found) => found.lot.holder === holder),
        ),
      ).map(({ dividend }) => dividend);
    const sum = (values: readonly (number | undefined)[]) =>
      values.reduce<number>((all, value) => all + (value ?? 0), 0);
    for (let bits = 1; bits < 2 ** people.length; bits += 1) {
      const chosen = people.filter((_, index) => (bits & (1 << index)) !== 0);
      const expected = chosen.flatMap(lots);
      const rows = rowsOf(chosen);
      const total = totalOfRows(rows);
      const gross = sum(expected.map((each) => each.gross));
      const net = sum(expected.map((each) => each.net));
      expect(total).toMatchObject({ gross, net });
      const cost = sum(expected.map((each) => each.cost));
      expect(total.onCost).toBe(cost > 0 ? gross / cost : undefined);
      expect(sum(comingMonths(rows, TODAY, false).map((month) => month.net))).toBe(net);
      expect(sum(monthlyNets(comingMonths(rows, TODAY, false)))).toBe(net);
      expect(sum(shareRows(rows, false).map(({ total }) => total.gross))).toBe(gross);
      expect(sum(listYields(rows, 'all').rows.map(({ total }) => total.gross))).toBe(gross);
    }
    expect(totalOfRows(rowsOf(people))).toEqual(totalOfRows(rowsOf()));
  });

  it('金と、手放したものと、選んだ人の持ち分のないものは入れない', () => {
    expect(names(rowsOf())).not.toContain('金地金');
    const gone = { ...CAR, product: { ...CAR.product, disposedOn: TODAY } };
    expect(rowsOf([], [gone])).toEqual([]);
    expect(names(rowsOf(['みお']))).toEqual(['ほしぞら食品', 'あおぞら自動車']);
  });
});

describe('一覧の並び', () => {
  it('利回りは高い順。予定のないものは最後で、数を添える', () => {
    const fund = {
      ...FUND,
      product: { ...FUND.product, asset: { type: 'fund', highDividend: true } },
    };
    const list = listYields(rowsOf([], [...ALL.filter((each) => each !== FUND), fund]), 'high');
    expect(names(list.rows)).toEqual([
      ...['みどり銀行', '米国高配当株 ETF', 'あおぞら自動車', '世界の投資信託'],
    ]);
    expect(list.unplanned).toBe(1);
    expect(listYields(rowsOf(), 'all').unplanned).toBe(0);
    expect(listYields([], 'all')).toMatchObject({ rows: [], total: { onCost: undefined } });
  });

  it('隠している間は、額の多い順が分からないように、名前の順にする', () => {
    const shown = names(shareRows(rowsOf(), false));
    expect(shown).toEqual(['あおぞら自動車', '米国高配当株 ETF', 'みどり銀行', 'ほしぞら食品']);
    const hidden = names(shareRows(rowsOf([], ALL, true), true));
    expect(hidden).toEqual([...hidden].sort(new Intl.Collator('ja').compare));
    const months = comingMonths(rowsOf([], ALL, true), TODAY, true);
    const june = names(months.find(({ month }) => month.endsWith('06-01'))?.payments ?? []);
    expect(june).toEqual([...june].sort(new Intl.Collator('ja').compare));
  });

  it('入る予定は近い月から。次の配当は、その月の 1 銘柄と、ほかの数', () => {
    const months = comingMonths(rowsOf(), TODAY, false);
    expect(months.map(({ month, net }) => [month, net])).toEqual([
      ['2026-12-01', 110_580],
      ['2027-03-01', 15_777],
      ['2027-06-01', 134_485],
      ['2027-09-01', 15_777],
    ]);
    expect(nextDividend(months)).toMatchObject({
      ...{ entry: { id: 'あおぞら自動車' }, month: '2026-12-01', net: 62_929, others: 2 },
    });
    expect(nextDividend([])).toBeUndefined();
  });

  it('近いうちに決まる日は 120 日先まで。持っていないものは出さない', () => {
    expect(listHolds(rowsOf(), TODAY).map((row) => [row.entry.id, row.on, row.daysLeft])).toEqual([
      ['あおぞら自動車', '2027-03-29', 90],
      ['ほしぞら食品', '2027-03-29', 90],
      ['みどり銀行', '2027-03-29', 90],
    ]);
    expect(names(listHolds(rowsOf(['みお'], [BANK, FOOD]), TODAY))).toEqual(['ほしぞら食品']);
    expect(listHolds(rowsOf(), day('2027-04-01'))).toEqual([]);
  });

  it('高配当の印は、直せるものだけに付けられる', () => {
    const vault = (id: string, canChange: boolean) => ({ id, canChange }) as unknown as VaultChoice;
    const entries = [...ALL, { ...FOOD, id: '見るだけ', vaultId: 'theirs' }];
    const found = highChoices(
      { entries, vaults: [vault('mine', true), vault('theirs', false)], countsBenefits: true },
      TODAY,
      [],
    );
    expect(names(found).sort()).toEqual([FUND, FOOD, ETF, BANK, CAR].map(({ id }) => id).sort());
    expect(found.find(({ entry }) => entry === FUND)).toMatchObject({
      ...{ isHigh: false, isPlanned: false, onCost: undefined },
    });
  });
});

describe('期限', () => {
  it('「いつまで持つか」が出て、知らせるものとして数える', () => {
    const { withinHalfYear } = listDeadlines([BANK, GOLD], TODAY);
    expect(withinHalfYear).toMatchObject([
      { entry: { id: 'みどり銀行' }, deadline: { item: 'dividend', dueOn: '2027-03-29' } },
    ]);
    expect(hasNotice([BANK])).toBe(true);
    expect(hasNotice([ETF])).toBe(false);
  });
});

describe('入力', () => {
  it.each([
    ['3月29日', '03-29'],
    ['３月２９日', '03-29'],
    ['3 月 29 日', '03-29'],
    ['3/29', '03-29'],
    ['03-29', '03-29'],
    ['2月29日', '02-29'],
    ['2月30日', undefined],
    ['13月1日', undefined],
    ['3月', undefined],
    ['329', undefined],
    ['2027-03-29', undefined],
    ['', undefined],
  ])('いつまで持つか: %s', (text, value) => {
    expect(parseHold(text)).toBe(value);
    if (value !== undefined) expect(parseHold(holdText(value))).toBe(value);
  });

  const blank = planFields({});

  it('回数を増やすと、はじめの回から等しく空けた回になる。手を付けた欄は替えない', () => {
    const first = withRound(withRounds(blank.rounds, 4), 0, {
      ...{ amount: '45', holdUntil: '3月31日', month: '6' },
    });
    expect(first.map(({ amount, holdUntil, month }) => [amount, holdUntil, month])).toEqual([
      ['45', '3月31日', '6'],
      ['45', '6月30日', '9'],
      ['45', '9月30日', '12'],
      ['45', '12月31日', '3'],
    ]);
    const edited = withRound(withRound(first, 1, { amount: '50' }), 0, { amount: '46' });
    expect(edited.map(({ amount }) => amount)).toEqual(['46', '50', '46', '46']);
    expect(withRounds(edited, 2)).toEqual(edited.slice(0, 2));
    expect(withRounds(edited, 12)).toHaveLength(12);
    expect(roundChoices(3)).toEqual([1, 2, 3, 4, 12]);
  });

  const months = (rounds: readonly { month: string }[]) => rounds.map(({ month }) => Number(month));

  it('はじめの回を入れてから回数を替えても、月が重ならず、抜けない', () => {
    const two = withRound(blank.rounds, 0, { amount: '45', holdUntil: '3月31日', month: '6' });
    expect(months(two)).toEqual([6, 12]);
    expect(months(withRounds(two, 4))).toEqual([6, 9, 12, 3]);
    expect(withRounds(two, 4)[1]?.holdUntil).toBe('6月30日');
    expect(months(withRounds(two, 12))).toEqual([6, 7, 8, 9, 10, 11, 12, 1, 2, 3, 4, 5]);
    expect(withRounds(withRounds(two, 12), 2)).toEqual(two);
    // 手を付けた回は残す
    const edited = withRound(two, 1, { amount: '50' });
    expect(withRounds(edited, 4).map(({ amount }) => amount)).toEqual(['45', '45', '50', '45']);
    expect(withRounds(blank.rounds, 4)).toHaveLength(4);
  });

  it('入っている予定は、回数を増やしても減らしても、月も ID も変えない', () => {
    const two = planFields({ dividends: [pay(45, 6), pay(45, 12)] }).rounds;
    const four = withRounds(two, 4);
    expect(months(four)).toEqual([6, 9, 12, 3]);
    expect([four[0], four[2]]).toEqual(two);
    const quarterly = planFields({ dividends: [3, 6, 9, 12].map((month) => pay(1, month)) });
    expect(months(withRounds(quarterly.rounds, 2))).toEqual([3, 9]);
    const uneven = planFields({ dividends: [pay(1, 6), pay(1, 11)] }).rounds;
    expect(months(withRounds(uneven, 4))).toEqual([6, 9, 11, 12]);
  });

  it('回をなくして同じ月に足し直したら、前の予定を直したことにする', () => {
    const later = { ...pay(45, 12, '09-28'), notice: [30] };
    const seen = { dividends: [pay(45, 6, '03-29'), later] };
    const fields = planFields(seen);
    const plan = toPlan(
      { ...fields, rounds: withRounds(withRounds(fields.rounds, 1), 2) },
      seen,
      undefined,
    );
    if (typeof plan === 'string') throw new Error(plan);
    expect(plan.dividends[1]).toMatchObject({ id: later.id, month: 12, notice: [30] });
  });

  it('知らせるかを選び直さなければ、回ごとの違いを残す', () => {
    const seen = {
      dividends: [{ ...pay(1, 1, '01-31'), notice: [] }, pay(1, 7, '07-31')],
    };
    const save = (notifies: boolean) => {
      const plan = toPlan({ ...planFields(seen), notifies }, seen, undefined);
      return typeof plan === 'string' ? plan : plan.dividends.map(({ notice }) => notice);
    };
    expect(save(true)).toEqual([[], undefined]);
    expect(save(false)).toEqual([[], []]);
  });

  it('決まりに合わない欄の名前を返す', () => {
    const round = { amount: '45', holdUntil: '3月29日', month: '6' };
    const plan = (part: object, more = {}) =>
      toPlan({ ...blank, rounds: [round, { ...round, ...part }], ...more }, {}, undefined);
    expect(plan({ amount: '0' })).toBe('1 amount');
    expect(plan({ amount: '' })).toBe('1 amount');
    expect(plan({ holdUntil: '2月30日' })).toBe('1 holdUntil');
    expect(plan({ month: '' })).toBe('1 month');
    expect(plan({}, { payoutRatio: '多い' })).toBe('payoutRatio');
    expect(plan({}, { payoutRatio: '35.5%' })).toMatchObject({ payoutRatio: 35.5 });
    expect(plan({ holdUntil: '' }, { notifies: false })).toEqual({
      dividends: [
        { amount: 45, month: 6, holdUntil: '03-29', notice: [] },
        { amount: 45, month: 6, holdUntil: undefined },
      ],
    });
  });

  it('触っていない欄は、範囲を外れた値でも残し、選んであった知らせる日数も残す', () => {
    const dividends: Dividend[] = [
      { ...pay(-1, 99, 'いつか'), notice: [30] },
      { ...pay(1, 1, '01-31'), notice: [] },
    ];
    const seen = { dividends, payoutRatio: -5 };
    const plan = toPlan(planFields(seen), seen, undefined);
    if (typeof plan === 'string') throw new Error(plan);
    expect(plan.payoutRatio).toBe(-5);
    const byMonth = [...plan.dividends].sort((a, b) => b.month - a.month);
    expect(byMonth[0]).toMatchObject({ amount: -1, month: 99, holdUntil: 'いつか', notice: [30] });
  });

  it('入った額は、今日までの日付で、手取りはなくてもよい', () => {
    const input = { on: '2026-12-04', amount: '42.5', received: '' };
    expect(toDividendRecord('x', input, undefined, TODAY)).toEqual({
      ...{ id: 'x', on: '2026-12-04', amount: 42.5, received: undefined },
    });
    expect(toDividendRecord('x', { ...input, on: '2026-12-30' }, undefined, TODAY)).toBe('on');
    expect(toDividendRecord('x', { ...input, amount: '0' }, undefined, TODAY)).toBe('amount');
    expect(toDividendRecord('x', { ...input, received: '1.5' }, undefined, TODAY)).toBe('received');
    expect(recordFields(undefined, TODAY)).toEqual({ on: TODAY, amount: '', received: '' });
  });
});

describe('保存', () => {
  function device(start: Product) {
    const held = { product: start, writes: 0 };
    const entries = createEntries({
      amend: (_id, decide) => {
        const decided = decide(held.product);
        if (typeof decided === 'string') return Promise.resolve(decided);
        if (decided !== held.product) held.writes += 1;
        held.product = decided;
        return Promise.resolve(null);
      },
      now: () => 5,
    });
    return { held, entries };
  }
  const product = CAR.product as Product;
  const plan = { dividends: [{ amount: 1, month: 1 }] };

  it('見せていた予定がほかで変わっていたら、上書きしない', async () => {
    const { held, entries } = device(product);
    expect(await entries.setDividends('p', {}, plan)).toBe('changed');
    expect(await entries.setDividends('p', seenDividends(product), plan)).toBeNull();
    expect(held.product.dividends).toHaveLength(1);
    const many = { dividends: Array.from({ length: 13 }, () => ({ amount: 1, month: 1 })) };
    expect(await entries.setDividends('p', seenDividends(held.product), many)).toBe(
      'too-many-dividends',
    );
  });

  it('入った額を足して、直して、消す', async () => {
    const { held, entries } = device(product);
    const record = { id: nextId(), on: TODAY, amount: 42 };
    expect(await entries.addDividendRecord('p', record)).toBeNull();
    const old = { ...record, amount: 1 };
    expect(await entries.editDividendRecord('p', old, record)).toBe('changed');
    expect(await entries.editDividendRecord('p', record, { ...record, received: 9 })).toBeNull();
    expect(await entries.removeDividendRecord('p', { ...record, received: 9 })).toBeNull();
    expect(held.product).not.toHaveProperty('dividendLog');
  });

  it('高配当の印が変わらなければ、書かない', async () => {
    const { held, entries } = device(product);
    expect(await entries.setHighDividend('p', true)).toBeNull();
    expect(held.writes).toBe(0);
    expect(await entries.setHighDividend('p', false)).toBeNull();
    expect(held.writes).toBe(1);
  });
});

describe('見せるもの', () => {
  it('重なりの文に、隠している間は、額も数も出ない', () => {
    const own = CAR.product as Product;
    const [mine] = own.dividends ?? [];
    const [held] = own.lots ?? [];
    if (!mine || !held) throw new Error('見本がない');
    const plan = { item: 'dividend', key: `dividend:${mine.id}`, mine, theirs: undefined } as const;
    expect(showsAmount(plan)).toBe(true);
    expect(sideText(plan, 'mine', own)).toContain('1 株 45円');
    expect(sideText(plan, 'mine', own)).toContain('3月29日');
    expect(sideText(plan, 'mine', own, {}, true)).not.toContain('45');
    const { cost, ...free } = held;
    expect(cost).toBe(2000);
    const share = { item: 'lot', key: `lot:${held.id}`, mine: free, theirs: undefined } as const;
    expect(showsAmount(share)).toBe(true);
    expect(sideText(share, 'mine', own)).toContain('1,000 株');
    expect(sideText(share, 'mine', own, {}, true)).not.toContain('1,000');
  });

  it('エージェントが入れた配当を、確かめるものに数える', () => {
    expect(uncheckedText(addedByAgent(CAR.product as Product, 'お手伝い', 1))).toContain(
      '配当の予定',
    );
  });

  it('CSV と JSON に入る', async () => {
    const product = {
      ...(CAR.product as Product),
      dividendLog: [
        { id: nextId(), on: day('2026-12-04'), amount: 42, received: 58_733 },
        { id: nextId(), on: day('2026-06-10'), amount: 40 },
      ],
    };
    const { csv, json } = await exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), 0, () =>
        Promise.reject(new Error('書類はない')),
      ),
    );
    expect(csv).toContain(
      '"6月ごろ 1 株 45 円 03-29 まで持つ\n12月ごろ 1 株 45 円 09-28 まで持つ"',
    );
    expect(csv).toContain('"2026-06-10 1 株 40 円\n2026-12-04 1 株 42 円 手取り 58733 円"');
    expect(csv).toContain('高配当の銘柄');
    expect(JSON.parse(json)).toMatchObject({ products: [{ dividends: product.dividends }] });
  });

  it('道から画面が決まる', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(routeOf(dividendPath(id))).toEqual({ screen: 'dividend', id, entryId: null });
    expect(routeOf(dividendPath(id, 'plan'))).toEqual({ screen: 'dividend', id, entryId: 'plan' });
    expect(routeOf(dividendPath(id, '000000000001'))).toMatchObject({ entryId: '000000000001' });
    expect(routeOf(dividendPath(id, 'x'))).toBeNull();
    expect(
      [DIVIDENDS_PATH, YIELDS_PATH].map((path) => [routeOf(path)?.screen, isForm(path)]),
    ).toEqual([
      ['dividends', false],
      ['yields', false],
    ]);
    expect([HIGH_DIVIDENDS_PATH, dividendPath(id)].map(isForm)).toEqual([true, true]);
  });
});
