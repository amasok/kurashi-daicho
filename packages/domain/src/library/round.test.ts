// 積立と、分配金の再投資 (docs/assets.md の「積立と再投資」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { editedByAgent, markChecked, uncheckedItems } from './agent-mark.ts';
import { addLot, removeLot, replaceLot, withAsset } from './asset-record.ts';
import { heldLot } from './holding.ts';
import { planKey } from './items.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import {
  type DatedPrice,
  emptyRounds,
  fillRounds,
  moveRounds,
  type PlanInput,
  reopenRound,
  roundTradeId,
  setPlan,
  skipRound,
  withPlan,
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
    expect(again).toEqual({ product: once, ignored: ['2026-10-13'], empty: [] });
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

  it('エージェントが変えた設定の印は、人が持ち分を直しても残り、設定を決め直すか、持ち分を消すと外れる', () => {
    const plan = { amount: 10_000, day: 25, from: '2027-01' };
    const after = done(withPlan(fund, HARUTO, input({ plan }), NOW));
    const marked = editedByAgent(fund, after, '架空', NOW, undefined, [planKey(HARUTO)]);
    expect(uncheckedItems(marked)).toEqual([`lot:${HARUTO}`, planKey(HARUTO)]);
    // withPlan は、人が確かめたことにしない
    const again = done(withPlan(marked, HARUTO, input({ plan: { ...plan, amount: 5 } }), NOW));
    expect(uncheckedItems(again)).toEqual(uncheckedItems(marked));

    const edited = done(replaceLot(marked, { id: HARUTO, quantity: 5 }, NOW));
    expect(uncheckedItems(edited)).toEqual([planKey(HARUTO)]);
    expect(uncheckedItems(set(marked, { plan: { ...plan, amount: 5 } }))).toEqual([]);
    expect(uncheckedItems(removeLot(marked, HARUTO, NOW))).toEqual([]);

    const merge = (mine: Product) => {
      const result = mergeProducts({ base: fund, mine, theirs: marked });
      if (result.status !== 'merged') throw new Error(result.status);
      return uncheckedItems(result.product);
    };
    expect(merge({ ...fund, note: '架空のメモ', editedAt: NOW })).toContain(planKey(HARUTO));
    expect(merge(done(removeLot(fund, MIO, NOW)))).toContain(planKey(HARUTO));
  });

  it('決算の月だけを変えた印も、銘柄のほかの項目を直しても残り、まとめても残る', () => {
    const distribution = { day: 20, months: [3, 6, 9, 12] };
    const after = done(withPlan(fund, HARUTO, input({ distribution }), NOW));
    const marked = editedByAgent(fund, after, '架空', NOW, undefined, [planKey(HARUTO)]);
    const { type = 'fund' } = fund.asset ?? {};
    const edited = done(withAsset(marked, { type, region: '架空の地域' }, NOW));
    expect(uncheckedItems(edited)).toEqual([planKey(HARUTO)]);
    const months = { distribution: { day: 20, months: [6, 12] } };
    expect(uncheckedItems(set(marked, months))).toEqual([]);
    const mine = { ...fund, note: '架空のメモ', editedAt: NOW };
    const result = mergeProducts({ base: fund, mine, theirs: marked });
    if (result.status !== 'merged') throw new Error(result.status);
    expect(uncheckedItems(result.product)).toContain(planKey(HARUTO));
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

describe('買い増しを足さずに済ませた再投資', () => {
  const PAID = { distribution: { day: 20, months: [3, 6, 9, 12] } };
  const START = lotOf({ holder: 'はると', reinvests: [{ from: '2026-06' }] }, PAID);
  const LATER = '2027-01-10';
  const KEY = `round:${HARUTO}:2026-06`;
  /** 6 月は 0、9 月と 12 月は入れた記録に、エージェントの印を付けたもの */
  function byAgent(before: Product, ...answers: (readonly [string, number, number])[]): Product {
    const dates = answers.map(([on, price, distribution]) => ({
      ...{ on: date(on), price, distribution },
    }));
    const result = fillRounds(before, dates, date(LATER), NOW);
    if ('problem' in result) throw new Error(result.problem);
    return done(editedByAgent(before, result.product, '架空', NOW, undefined, result.empty));
  }
  const EMPTY = byAgent(
    START,
    ['2026-06-22', 20_000, 0],
    ['2026-09-24', 20_000, 100],
    ['2026-12-21', 20_000, 100],
  );
  const reopen = (product: Product, month = '2026-06') =>
    done(reopenRound(product, { lotId: HARUTO, month }, NOW + 1));

  it('分配金が 0 か、1 口に足りない回にだけ、印を付ける', () => {
    expect(EMPTY.rounds).toEqual([{ id: HARUTO, reinvest: { until: '2026-12' } }]);
    expect(uncheckedItems(EMPTY).filter((key) => key.startsWith('round:'))).toEqual([KEY]);
    expect(emptyRounds(EMPTY)).toEqual([{ lotId: HARUTO, month: '2026-06', on: '2026-06-22' }]);
    const tiny = byAgent(START, ['2026-06-22', 900_000_000, 0.0001]);
    expect(uncheckedItems(tiny)).toEqual([KEY]);
  });

  it('その日に 1 口も持っていなければ、確かめることはない', () => {
    const none = { ...START, lots: [{ ...START.lots?.[0], id: HARUTO, quantity: 0 }] };
    expect(uncheckedItems(byAgent(none, ['2026-06-22', 20_000, 0]))).toEqual([]);
  });

  it('もう一度入れると、その月だけをまた頼み、済んだ月は増えない', () => {
    const again = reopen(EMPTY);
    expect(uncheckedItems(again)).not.toContain(KEY);
    expect(asked(again, LATER)).toEqual(['2026-06-22 分配金']);
    const after = filled(again, LATER, ['2026-06-22', 20_000, 100]);
    expect(after.trades).toHaveLength(3);
    expect(after.rounds).toEqual(EMPTY.rounds);
    expect(asked(after, LATER)).toEqual([]);
    expect(reopenRound(after, { lotId: HARUTO, month: '2026-06' }, NOW)).toBe('changed');
  });

  it('もう一度頼んでいる間も、「ない」と返せ、後の月は 1 つにまとまる', () => {
    const moved = filled(reopen(EMPTY), LATER, ['2026-06-22']);
    expect(asked(moved, LATER)).toEqual(['2026-06-23 分配金']);
    const [round] = dueRounds(moved, date(LATER));
    if (!round) throw new Error('回がない');
    const skipped = done(skipRound(moved, round, NOW));
    expect(skipped.rounds).toEqual(EMPTY.rounds);
  });

  it('もう一度頼んでいる月の設定は、やめても残る。残っていなければ、入れ直せない', () => {
    const stop = (product: Product) =>
      done(
        setPlan(product, HARUTO, { reinvest: { stopsAt: '2027-03' }, settlesNextDay: false }, NOW),
      );
    expect(asked(stop(reopen(EMPTY)), LATER)).toEqual(['2026-06-22 分配金']);
    const stopped = stop(byAgent(EMPTY));
    const gone = { ...stopped, lots: [{ id: HARUTO, quantity: 100_000 }] };
    expect(emptyRounds(gone)).toEqual([{ lotId: HARUTO, month: '2026-06', on: undefined }]);
    expect(reopenRound(gone, { lotId: HARUTO, month: '2026-06' }, NOW)).toBe('changed');
  });

  const merged = (base: Product | null, mine: Product, theirs: Product): Product => {
    const result = mergeProducts({ base, mine, theirs });
    if (result.status !== 'merged') throw new Error(result.status);
    return done(result.product);
  };
  const edited = (product: Product): Product => ({ ...product, place: '棚', editedAt: NOW + 5 });

  it('2 台で変えても、印と、もう一度頼むことが残る', () => {
    const other = edited(START);
    for (const both of [merged(START, other, EMPTY), merged(START, EMPTY, other)]) {
      expect(uncheckedItems(both)).toContain(KEY);
    }
    const later = edited(EMPTY);
    for (const both of [merged(EMPTY, reopen(EMPTY), later), merged(EMPTY, later, reopen(EMPTY))]) {
      expect(asked(both, LATER)).toEqual(['2026-06-22 分配金']);
      expect(uncheckedItems(both)).not.toContain(KEY);
    }
    const checked = markChecked(EMPTY);
    expect(uncheckedItems(merged(EMPTY, checked, later))).toEqual([]);
  });

  it('片方が入れ直していれば、また頼まない', () => {
    const base = reopen(EMPTY);
    const after = filled(base, LATER, ['2026-06-22', 20_000, 100]);
    for (const both of [merged(base, edited(base), after), merged(base, after, edited(base))]) {
      expect(asked(both, LATER)).toEqual([]);
      expect(both.trades).toHaveLength(3);
    }
  });

  it('同じ月を人が買い増していれば、足さなかったという印は残さない', () => {
    const mine = filled(START, LATER, ['2026-06-22', 20_000, 100]);
    const theirs = byAgent(START, ['2026-06-22', 20_000, 0]);
    const both = merged(START, mine, theirs);
    expect(both.trades).toHaveLength(1);
    expect(uncheckedItems(both)).toEqual([]);
  });

  const STOPPED = { reinvest: { stopsAt: '2027-01' }, settlesNextDay: false };
  const LOST = [{ lotId: HARUTO, month: '2026-06', on: undefined }];

  it('もう片方で再投資をやめて、頼めなくなったら、印に戻す', () => {
    const [mine, theirs] = [reopen(EMPTY), done(setPlan(EMPTY, HARUTO, STOPPED, NOW))];
    for (const both of [merged(EMPTY, mine, theirs), merged(EMPTY, theirs, mine)]) {
      expect(emptyRounds(both)).toEqual(LOST);
      expect(both.rounds).toEqual(EMPTY.rounds);
    }
  });

  it('決算の月を替えて、頼めなくなったときも、印に戻す', () => {
    const distribution = { day: 20, months: [12] };
    const after = done(
      setPlan(reopen(EMPTY), HARUTO, { distribution, settlesNextDay: false }, NOW),
    );
    expect(emptyRounds(after)).toEqual(LOST);
  });

  it('両方がもう一度頼み、片方だけが入れていても、また頼まない', () => {
    const waiting = reopen(EMPTY);
    const bought = filled(waiting, LATER, ['2026-06-22', 20_000, 100]);
    for (const both of [merged(EMPTY, waiting, bought), merged(EMPTY, bought, waiting)]) {
      expect(asked(both, LATER)).toEqual([]);
      expect(uncheckedItems(both)).not.toContain(KEY);
    }
  });

  it('手放したものは頼まないので、入れ直させず、印を残す', () => {
    const gone = { ...EMPTY, disposedOn: date('2027-01-05') };
    expect(emptyRounds(gone)).toEqual(LOST);
    expect(reopenRound(gone, { lotId: HARUTO, month: '2026-06' }, NOW)).toBe('changed');
  });

  it.each(['A', '3', '', '2026-13', '2026-06:x', '9999-01'])(
    '細工した印の月 %j でも、終わる',
    (month) => {
      const agent = { ...EMPTY.agent, unchecked: [`round:${HARUTO}:${month}`] };
      const product = done({ ...EMPTY, agent } as Product);
      expect(emptyRounds(product)).toEqual([]);
    },
  );

  it('印も、設定も、もう一度入れる月も多い、細工した記録でも遅くならない', () => {
    const monthOf = (index: number) =>
      `${String(2000 + Math.floor(index / 12))}-${String((index % 12) + 1).padStart(2, '0')}`;
    const months = (count: number) => Array.from({ length: count }, (_, index) => monthOf(index));
    const product = {
      ...EMPTY,
      lots: [
        {
          ...{ id: HARUTO, quantity: 1 },
          reinvests: months(300).map((month) => ({ from: month, until: month })),
        },
      ],
      rounds: [{ id: HARUTO, reinvest: { until: '2999-12', again: months(500) } }],
      agent: {
        ...{ name: '架空', at: 1, action: 'edited' as const },
        unchecked: months(250).map((month) => `round:${HARUTO}:${month}`),
      },
    };
    const start = Date.now();
    expect(emptyRounds(product)).toHaveLength(250);
    expect(dueRounds(product, TODAY).length).toBeGreaterThan(0);
    // 掛け合わせて調べると、1 秒を超える
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('持ち分を消すと、印も消える', () => {
    expect(uncheckedItems(removeLot(EMPTY, HARUTO, NOW)).join()).not.toContain('round:');
    const cleaned = editedByAgent(EMPTY, removeLot(EMPTY, HARUTO, NOW), '架空', NOW);
    expect(uncheckedItems(cleaned).join()).not.toContain('round:');
  });

  it('細工した、ずっと先まで済んだ記録でも、1 か月ずつ調べない', () => {
    const lots = Array.from({ length: 40 }, (_, index) => ({
      ...{ id: careIdOf(index + 1), quantity: 1, reinvests: [{ from: '1900-01' }] },
    }));
    const reinvest = { until: '2999-12', again: ['1900-03'] };
    const product = {
      ...{ ...START, lots, rounds: lots.map(({ id }) => ({ id, reinvest })) },
    };
    const start = Date.now();
    expect(dueRounds(product, TODAY)).toHaveLength(40);
    expect(Date.now() - start).toBeLessThan(200);
  });
});

it('積立の額で 1 口も買えない値段は断り、その月を済んだことにしない', () => {
  expect(fill(fund, '2026-12-15', ['2026-10-13', 999_999_999])).toBe('no-units');
});
