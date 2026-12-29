// 積立と、分配金の再投資 (docs/assets.md の「積立と再投資」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addLot, removeLot, replaceLot, withAsset } from './asset-record.ts';
import { heldLot } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import {
  type DatedPrice,
  fillRounds,
  moveRounds,
  type PlanInput,
  roundTradeId,
  setPlan,
  skipRound,
} from './round-record.ts';
import { dueRounds, nextRound, runningPlanOf, pastDates, settlesOn, trackOf } from './round.ts';
import { careIdOf, date, fund, stock } from './test-support.ts';
import { removeTrade } from './trade-record.ts';

const NOW = 2000;
const [HARUTO, MIO] = [careIdOf(1), careIdOf(2)];
const TODAY = date('2026-12-15');

function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  expect(parseProduct(JSON.stringify(changed)).status).toBe('editable');
  return changed;
}
function fill(
  product: Product,
  today: string,
  ...answers: (readonly [string, number?, number?])[]
) {
  const prices = answers.map(([on, price, distribution]): DatedPrice => ({
    on: date(on),
    price,
    distribution,
  }));
  const filled = fillRounds(product, prices, date(today), NOW);
  if ('problem' in filled) return filled.problem;
  return done(filled.product);
}
const filled = (...args: Parameters<typeof fill>): Product => done(fill(...args));
const asked = (product: Product, today: string) =>
  pastDates(product, date(today)).map(({ on, needsDistribution }) =>
    needsDistribution ? `${on} 分配金` : on,
  );
const held = (product: Product, lotId: string) => {
  const lot = product.lots?.find(({ id }) => id === lotId);
  if (!lot) throw new Error('持ち分がない');
  return heldLot(product, lot);
};
const lotOf = (part: object, asset: object = {}): Product => ({
  ...fund,
  asset: { type: 'fund', per: 10_000, ...asset },
  lots: [{ id: HARUTO, quantity: 100_000, ...part }],
});

describe('約定の日', () => {
  it.each([
    ['土曜なら月曜', '2026-10', 10, '2026-10-13', '2026-10-14'],
    ['日曜と祝日が続く', '2027-01', 10, '2027-01-12', '2027-01-13'],
    ['大みそかは、年が明けてから', '2026-12', 31, '2027-01-04', '2027-01-05'],
    ['その日がない月は、月末', '2027-02', 31, '2027-03-01', '2027-03-02'],
    ['翌営業日が年末年始をまたぐ', '2026-12', 30, '2026-12-30', '2027-01-04'],
    ['5 月の連休', '2026-05', 3, '2026-05-07', '2026-05-08'],
  ])('%s', (_, month, day, same, next) => {
    expect(settlesOn(month, day, {})).toBe(same);
    expect(settlesOn(month, day, { settlesNextDay: true })).toBe(next);
  });
});

describe('頼む日', () => {
  it('抜けた月の分も全部、2 人いても日ごとに 1 つだけ頼む', () => {
    expect(asked(fund, '2026-12-15')).toEqual(['2026-10-13', '2026-11-10', '2026-12-10']);
  });

  it('その日の夜に出る基準価額は、次の日から頼む', () => {
    expect(asked(fund, '2026-10-13')).toEqual([]);
    expect(asked(fund, '2026-10-14')).toEqual(['2026-10-13']);
  });

  it('決算日には、分配金も頼む', () => {
    expect(asked(fund, '2026-12-22').at(-1)).toBe('2026-12-21 分配金');
  });

  it('始まりの日より前の月と、手放したものと、投資信託でないものは、頼まない', () => {
    const plans = [{ amount: 1000, day: 10, from: '2026-01' }];
    expect(asked(lotOf({ plans, boughtOn: date('2026-11-01') }), '2026-12-15')).toEqual([
      '2026-11-10',
      '2026-12-10',
    ]);
    expect(asked({ ...fund, disposedOn: TODAY }, '2026-12-15')).toEqual([]);
    expect(asked({ ...fund, deletedAt: 1 }, '2026-12-15')).toEqual([]);
    expect(asked({ ...stock, lots: fund.lots ?? [] }, '2026-12-15')).toEqual([]);
  });

  it('範囲を外れた設定と、ずっと昔からの設定でも、止まらない', () => {
    expect(
      asked(lotOf({ plans: [{ amount: -1, day: 40, from: '2026-01' }] }), '2026-12-15'),
    ).toEqual([]);
    const old = lotOf({ plans: [{ amount: 1, day: 1, from: '1900-01' }] });
    expect(pastDates(old, TODAY)).toHaveLength(12);
    const later = { ...old.lots?.[0], id: HARUTO, quantity: 1, boughtOn: date('2999-12-01') };
    expect(pastDates({ ...old, lots: [later] }, TODAY)).toEqual([]);
  });

  it('次の約定の日', () => {
    const [first] = fund.lots ?? [];
    if (!first) throw new Error('持ち分がない');
    expect(nextRound(fund, first, 'plan', TODAY)?.on).toBe('2027-01-12');
    expect(nextRound(fund, first, 'reinvest', TODAY)).toBeUndefined();
  });
});

describe('記録する', () => {
  it('その日の値段で、口数を切り捨てて、全員の分を買い増す', () => {
    const after = filled(fund, '2026-12-15', ['2026-10-13', 23_456]);
    // 50,000 ÷ 23,456 × 10,000 = 21,316.5…
    expect(held(after, HARUTO).quantity).toBe(121_316);
    expect(held(after, MIO).quantity).toBe(212_789);
    expect(after.trades).toHaveLength(2);
    expect(after.trades?.[0]).toMatchObject({ from: 'plan', kind: 'buy', price: 23_456 });
    expect(asked(after, '2026-12-15')).toEqual(['2026-11-10', '2026-12-10']);
  });

  it('いまの値段と、確かめた時刻は変えない', () => {
    const after = filled(fund, '2026-12-15', ['2026-10-13', 23_456], ['2026-11-10', 24_000]);
    expect(after.quotes).toEqual(fund.quotes);
  });

  it('同じ日をもう 1 度入れても、頼んでいない日を入れても、増えない', () => {
    const once = filled(fund, '2026-12-15', ['2026-10-13', 23_456]);
    const again = fillRounds(once, [{ on: date('2026-10-13'), price: 1 }], TODAY, NOW);
    expect(again).toEqual({ product: once, ignored: ['2026-10-13'] });
    expect(filled(fund, '2026-12-15', ['2026-10-12', 23_456])).toBe(fund);
  });

  it('値段がない日は、次の営業日を頼み直し、10 回続いたら止める', () => {
    let after = filled(fund, '2026-12-15', ['2026-10-13']);
    expect(asked(after, '2026-12-15')[0]).toBe('2026-10-14');
    expect(filled(after, '2026-12-15', ['2026-10-13'])).toBe(after);
    for (let count = 0; count < 10; count += 1) {
      after = filled(after, '2026-12-15', [asked(after, '2026-12-15')[0] ?? '']);
    }
    expect(asked(after, '2026-12-15')).toEqual(['2026-11-10', '2026-12-10']);
    const stopped = dueRounds(after, TODAY).filter(({ isStopped }) => isStopped);
    expect(stopped).toHaveLength(2);
    const moved = done(moveRounds(after, stopped, date('2026-10-15'), NOW));
    expect(asked(moved, '2026-12-15')[0]).toBe('2026-10-15');
    expect(filled(moved, '2026-12-15', ['2026-10-15', 20_000]).trades).toHaveLength(2);
  });

  it('買われなかった月は飛ばし、1 人だけでも飛ばせる', () => {
    const [round] = dueRounds(fund, TODAY);
    if (!round) throw new Error('回がない');
    const after = filled(done(skipRound(fund, round, NOW)), '2026-12-15', ['2026-10-13', 20_000]);
    expect(after.trades?.map(({ lotId }) => lotId)).toEqual([MIO]);
    expect(asked(after, '2026-12-15')).toEqual(['2026-11-10', '2026-12-10']);
  });

  it('記録した買い増しを人が消しても、また頼まない', () => {
    const after = filled(fund, '2026-10-20', ['2026-10-13', 20_000]);
    const id = roundTradeId({ kind: 'plan', lotId: HARUTO, month: '2026-10' });
    expect(asked(done(removeTrade(after, id, NOW)), '2026-10-20')).toEqual([]);
  });

  it('後の月を先に入れても、済んだ月は 1 つの月にまとまる', () => {
    let after = filled(fund, '2026-12-15', ['2026-12-10', 20_000]);
    expect(trackOf(after, HARUTO, 'plan')).toEqual({ done: ['2026-12'] });
    after = filled(after, '2026-12-15', ['2026-10-13', 20_000], ['2026-11-10', 20_000]);
    expect(trackOf(after, HARUTO, 'plan')).toEqual({ until: '2026-12' });
  });

  it('20 年続けて古い買い増しがまとまっても、2 重にならず、進み具合も大きくならない', () => {
    let after = lotOf({ plans: [{ amount: 10_000, day: 10, from: '2006-01' }] });
    for (let rest = pastDates(after, TODAY); rest.length > 0; rest = pastDates(after, TODAY)) {
      after = filled(after, TODAY, ...rest.map(({ on }) => [on, 10_000] as const));
    }
    expect(held(after, HARUTO).quantity).toBe(100_000 + 252 * 10_000);
    expect(after.rounds).toEqual([{ id: HARUTO, plan: { until: '2026-12' } }]);
  });
});

describe('分配金の再投資', () => {
  const paid = (answers: Parameters<typeof fill>[2][], today = '2026-12-22') =>
    fill(fund, today, ...answers);
  const plans = [
    ['2026-10-13', 20_000],
    ['2026-11-10', 20_000],
    ['2026-12-10', 20_000],
  ] as [string, number][];

  it('決算日の前の口数で計算し、特定口座は税を引いて買い増す', () => {
    const after = done(paid([...plans, ['2026-12-21', 25_000, 100]]));
    // 200,000 + 15,000 × 3 = 245,000 口。2,450 円から 20.315 % を引いて 1,952 円
    const bought = after.trades?.find(({ from }) => from === 'reinvest');
    expect(bought).toMatchObject({ lotId: MIO, on: '2026-12-21', quantity: 780, price: 25_000 });
    expect(held(after, MIO).quantity).toBe(245_780);
  });

  it('NISA からは税を引かず、決算日に買った分には分配金を付けない', () => {
    const product = lotOf(
      {
        wrapper: 'nisa-growth',
        plans: [{ amount: 10_000, day: 21, from: '2026-12' }],
        reinvests: [{ from: '2026-12' }],
      },
      { distribution: { day: 21, months: [12] } },
    );
    const after = filled(product, '2026-12-22', ['2026-12-21', 10_000, 100]);
    expect(after.trades?.map(({ from, quantity }) => [from, quantity])).toEqual([
      ['plan', 10_000],
      ['reinvest', 1000],
    ]);
  });

  it('前の日の分が残っていれば、先に入れてもらう。分配金の額がなければ断る', () => {
    expect(paid([['2026-12-21', 25_000, 100]])).toBe('earlier-first');
    expect(paid([...plans, ['2026-12-21', 25_000]])).toBe('needs-distribution');
  });

  it('分配金が 0 なら、確かめたことだけを残す', () => {
    const after = done(paid([...plans, ['2026-12-21', 25_000, 0]]));
    expect(after.trades?.some(({ from }) => from === 'reinvest')).toBe(false);
    expect(asked(after, '2026-12-22')).toEqual([]);
  });

  it('口数が合わない持ち分の分は、頼まない', () => {
    const product = lotOf(
      { quantity: -1, reinvests: [{ from: '2026-12' }] },
      { distribution: { day: 21, months: [12] } },
    );
    expect(dueRounds(product, date('2026-12-22'))).toHaveLength(1);
    expect(asked(product, '2026-12-22')).toEqual([]);
  });
});

describe('人が決めるのを待つもの', () => {
  const sumOf = (kind: string, from: string, to: string) => ({
    ...{ id: careIdOf(90), lotId: HARUTO, kind, count: 2, quantity: '20000', amount: '0' },
    ...{ unpriced: 2, from: date(from), to: date(to) },
  });
  const other = { id: MIO, quantity: 1, plans: [{ amount: 1000, day: 20, from: '2026-12' }] };
  /** 6 月の決算日の口数が分からない */
  const unknown: Product = {
    ...lotOf({ reinvests: [{ from: '2026-06' }] }, { distribution: { day: 20, months: [6, 12] } }),
    tradeSums: [sumOf('buy', '2026-05-01', '2026-07-01')],
  };

  it('口数の分からない再投資があれば、その後の決算日も頼まない', () => {
    expect(dueRounds(unknown, date('2026-12-28'))).toHaveLength(2);
    expect(asked(unknown, '2026-12-28')).toEqual([]);
  });

  it('同じ日の、ほかの人の積立は記録する', () => {
    const product = { ...unknown, lots: [...(unknown.lots ?? []), other] };
    expect(asked(product, '2026-12-28')).toEqual(['2026-12-21']);
    const after = filled(product, '2026-12-28', ['2026-12-21', 20_000]);
    expect(after.trades?.map(({ lotId }) => lotId)).toEqual([MIO]);
  });

  it('まとめた売りの途中に入る積立は頼まず、ほかの日と、ほかの人の分は記録する', () => {
    const product = { ...fund, tradeSums: [sumOf('sell', '2026-10-01', '2026-10-30')] };
    const after = filled(product, '2026-12-15', ['2026-10-13', 20_000], ['2026-11-10', 20_000]);
    expect(after.trades?.map(({ lotId, on }) => `${lotId} ${on}`)).toEqual([
      `${MIO} 2026-10-13`,
      `${HARUTO} 2026-11-10`,
      `${MIO} 2026-11-10`,
    ]);
    expect(asked(after, '2026-12-15')).toEqual(['2026-12-10']);
  });
});

it('済んだ月がずっと先にある細工した記録でも、1 か月ずつ調べない', () => {
  const lots = Array.from({ length: 40 }, (_, index) => ({
    ...{ id: careIdOf(index + 1), quantity: 1 },
    plans: [{ amount: 1000, day: 1, from: '1900-01' }],
  }));
  const rounds = lots.map(({ id }) => ({ id, plan: { done: ['2999-12'] } }));
  const [first] = pastDates({ ...lotOf({}), lots, rounds }, TODAY);
  if (!first) throw new Error('頼む日がない');
  const start = Date.now();
  const result = fillRounds(
    { ...lotOf({}), lots, rounds },
    [{ on: first.on, price: 100 }],
    TODAY,
    NOW,
  );
  expect('product' in result).toBe(true);
  // 1 か月ずつ調べると、1 秒近くかかる
  expect(Date.now() - start).toBeLessThan(200);
});

describe('設定を替える', () => {
  const input = (part: Partial<PlanInput> = {}): PlanInput => ({
    ...{ settlesNextDay: false, ...part },
  });
  const set = (product: Product, part?: Partial<PlanInput>) =>
    done(setPlan(product, HARUTO, input(part), NOW));

  it('額を替えても、まだ値段を待っている月は、前の額で記録する', () => {
    const changed = set(fund, { plan: { amount: 10_000, day: 25, from: '2026-12' } });
    expect(dueRounds(changed, date('2026-12-28')).filter(({ lotId }) => lotId === HARUTO)).toEqual([
      expect.objectContaining({ month: '2026-10', amount: 50_000, on: '2026-10-13' }),
      expect.objectContaining({ month: '2026-11', amount: 50_000 }),
      expect.objectContaining({ month: '2026-12', amount: 10_000, on: '2026-12-25' }),
    ]);
  });

  it('やめても、それより前の月は残る。全部済めば、設定も残さない', () => {
    const stopped = set(fund, { plan: { stopsAt: '2026-11' } });
    expect(stopped.lots?.[0]?.plans).toEqual([
      { amount: 50_000, day: 10, from: '2026-10', until: '2026-10' },
    ]);
    const after = filled(stopped, '2026-12-15', ['2026-10-13', 20_000]);
    expect(set(after, { plan: { stopsAt: '2026-12' } }).lots?.[0]?.plans).toBeUndefined();
  });

  it('渡さなかったものは変わらず、決算日だけを直せる', () => {
    const { lots, asset } = set(fund, { distribution: { day: 25, months: [12, 6, 6] } });
    expect(lots).toEqual(fund.lots);
    expect(asset?.distribution).toEqual({ day: 25, months: [6, 12] });
    expect(set(fund, { settlesNextDay: true }).asset).toMatchObject({ settlesNextDay: true });
  });

  it('替えた月からは、前に決めた約定の日を使わない', () => {
    const [, , december] = dueRounds(fund, TODAY).filter(({ lotId }) => lotId === HARUTO);
    if (!december) throw new Error('回がない');
    const moved = done(moveRounds(fund, [december], date('2026-12-14'), NOW));
    const changed = set(moved, { plan: { amount: 10_000, day: 2, from: '2026-12' } });
    expect(asked(changed, '2026-12-15')).toEqual([
      '2026-10-13',
      '2026-11-10',
      '2026-12-02',
      '2026-12-10',
    ]);
  });

  it('先の月からやめても、それまでの積立は続いている', () => {
    const [lot] = set(fund, { plan: { stopsAt: '2027-03' } }).lots ?? [];
    if (!lot) throw new Error('持ち分がない');
    expect(runningPlanOf(fund, lot, TODAY)).toMatchObject({ amount: 50_000, until: '2027-02' });
    expect(runningPlanOf(fund, lot, date('2027-03-01'))).toBeUndefined();
  });

  it('決まりに合わない値と、投資信託でないものは断る', () => {
    const refused = (product: Product, part: Partial<PlanInput>) =>
      setPlan(product, HARUTO, input(part), NOW);
    expect(refused(fund, { plan: { amount: 0, day: 10, from: '2026-10' } })).toBe('invalid');
    expect(refused(fund, { plan: { amount: 1, day: 32, from: '2026-10' } })).toBe('invalid');
    const reinvest = { from: '2026-10' };
    expect(refused(fund, { distribution: { day: 1, months: [] } })).toBe('invalid');
    const { distribution, ...asset } = fund.asset ?? { type: 'fund' };
    expect(distribution).toBeDefined();
    expect(refused({ ...fund, asset }, { reinvest })).toBe('invalid');
    expect(refused(stock, {})).toBe('invalid');
  });

  it('持ち分を直しても設定は残り、消すと進み具合も消える', () => {
    const after = filled(fund, '2026-12-15', ['2026-10-13', 20_000]);
    const edited = done(replaceLot(after, { id: HARUTO, quantity: 1 }, NOW));
    expect(edited.lots?.[0]?.plans).toEqual(fund.lots?.[0]?.plans);
    expect(removeLot(after, HARUTO, NOW).rounds?.map(({ id }) => id)).toEqual([MIO]);
  });

  it('銘柄のことを直しても、決算日は残る', () => {
    const edited = done(withAsset(fund, { type: 'fund', region: '日本' }, NOW));
    expect(edited.asset?.distribution).toEqual(fund.asset?.distribution);
  });

  it('種類を替えると、決算日もなくなる', () => {
    const { lots, quotes, ...empty } = fund;
    expect([lots, quotes]).toBeDefined();
    const changed = done(withAsset(empty, { type: 'stock-jp' }, NOW));
    expect(changed.asset).toEqual({ type: 'stock-jp' });
  });
});

describe('2 台で変える', () => {
  const merged = (base: Product, mine: Product, theirs: Product): Product => {
    const result = mergeProducts({ base, mine, theirs });
    if (result.status !== 'merged') throw new Error(JSON.stringify(result));
    return done(result.product);
  };

  it('人とエージェントが同時に記録しても、1 か月に 1 つだけになる', () => {
    const mine = filled(fund, '2026-12-15', ['2026-10-13', 20_000], ['2026-11-10', 21_000]);
    const theirs = filled(fund, '2026-12-15', ['2026-10-13', 20_000], ['2026-12-10', 22_000]);
    const both = merged(fund, mine, theirs);
    expect(both.trades).toHaveLength(6);
    expect(held(both, HARUTO).quantity).toBe(100_000 + 25_000 + 23_809 + 22_727);
    expect(asked(both, '2026-12-15')).toEqual([]);
  });

  it('値段が違えば、その 1 つだけを選んでもらう', () => {
    const mine = filled(fund, '2026-12-15', ['2026-10-13', 20_000]);
    const theirs = filled(fund, '2026-12-15', ['2026-10-13', 21_000]);
    const result = mergeProducts({ base: fund, mine, theirs });
    expect(result.status === 'conflicted' && result.conflicts.map(({ item }) => item)).toEqual([
      'trade',
      'trade',
    ]);
  });

  it('記録している間に、もう片方が持ち分を直しても、聞かずに両方が残る', () => {
    const theirs = filled(fund, '2026-12-15', ['2026-10-13', 20_000]);
    const mine = done(
      setPlan(
        fund,
        HARUTO,
        { plan: { amount: 1000, day: 5, from: '2027-01' }, settlesNextDay: true },
        NOW,
      ),
    );
    const both = merged(fund, mine, theirs);
    expect(both.trades).toHaveLength(2);
    expect(both.lots?.[0]?.plans).toHaveLength(2);
    expect(trackOf(both, HARUTO, 'plan')).toEqual({ until: '2026-10' });
  });

  it('設定を替えて消した約定の日は、もう片方が値段だけを書いていても戻らない', () => {
    const start = filled(fund, '2026-12-15', ['2026-10-13']);
    const plan = { amount: 1000, day: 25, from: '2026-10' };
    const mine = done(setPlan(start, HARUTO, { plan, settlesNextDay: false }, NOW));
    const theirs = filled(start, '2026-12-15', ['2026-11-10', 20_000]);
    for (const both of [merged(start, mine, theirs), merged(start, theirs, mine)]) {
      const own = dueRounds(both, TODAY).filter(({ lotId }) => lotId === HARUTO);
      expect(own.map(({ on }) => on)).toEqual(['2026-10-26']);
    }
  });

  it('設定を替えた月に、もう片方が「ない」と返していても、新しい設定の日になる', () => {
    const plan = { amount: 1000, day: 25, from: '2026-10' };
    const none = (product: Product, on: string) => filled(product, '2026-11-01', [on]);
    const datesOf = (product: Product) =>
      dueRounds(product, date('2026-11-01'))
        .filter(({ lotId }) => lotId === HARUTO)
        .map(({ on }) => on);
    for (const [start, on] of [
      [none(fund, '2026-10-13'), '2026-10-14'],
      [fund, '2026-10-13'],
    ] as const) {
      const mine = done(setPlan(start, HARUTO, { plan, settlesNextDay: false }, NOW));
      const theirs = none(start, on);
      expect(datesOf(merged(start, mine, theirs))).toEqual(['2026-10-26']);
      expect(datesOf(merged(start, theirs, mine))).toEqual(['2026-10-26']);
      // 替えた後に、同じ端末で直した日は残る
      const again = none(mine, '2026-10-26');
      expect(datesOf(merged(start, again, theirs))).toEqual(['2026-10-27']);
      expect(datesOf(merged(start, theirs, again))).toEqual(['2026-10-27']);
    }
  });

  it('日を替えたものは後の日を取り、片方で済んでいれば済んだことにする', () => {
    const mine = filled(fund, '2026-12-15', ['2026-10-13'], ['2026-10-14'], ['2026-11-10']);
    const theirs = filled(fund, '2026-12-15', ['2026-10-13'], ['2026-11-10', 20_000]);
    const both = merged(fund, mine, theirs);
    expect(asked(both, '2026-12-15')).toEqual(['2026-10-15', '2026-12-10']);
  });

  it('片方が持ち分を消していても、もう片方が記録していれば、進み具合ごと戻す', () => {
    const start = filled(fund, '2026-12-15', ['2026-10-13', 20_000]);
    const mine = removeLot(start, HARUTO, NOW);
    const theirs = filled(start, '2026-12-15', ['2026-11-10', 20_000]);
    const both = merged(start, mine, theirs);
    expect(both.lots).toHaveLength(2);
    expect(asked(both, '2026-12-15')).toEqual(['2026-12-10']);
  });

  it('両方で消えた持ち分の進み具合は残さない', () => {
    const start = filled(fund, '2026-12-15', ['2026-10-13', 20_000]);
    const mine = removeLot(start, HARUTO, NOW);
    const theirs = done(addLot(start, { id: careIdOf(9), quantity: 1 }, NOW));
    expect(merged(start, mine, theirs).rounds?.map(({ id }) => id)).toEqual([MIO]);
  });
});
