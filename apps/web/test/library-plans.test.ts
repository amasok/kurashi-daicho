// 積立と再投資の、設定と、足りない日の値段の入力 (docs/assets.md の「積立と再投資」)。中身は架空のもの
import {
  type CalendarDate,
  type Conflict,
  editedByAgent,
  fillRounds,
  heldLots,
  type Lot,
  type Product,
} from '@torisetsu/domain/library';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createEntries } from '../src/contexts/library/application/entries.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  askedAssets,
  askedDates,
  chosenMonth,
  type PlanFields,
  planFields,
  planMonths,
  reinvestMonths,
  seenPlan,
  toDatedPrice,
  toMovedDate,
  toPlan,
} from '../src/contexts/library/application/plan-input.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { AgentNote } from '../src/contexts/library/ui/agent-note.tsx';
import { sideText, uncheckedText } from '../src/contexts/library/ui/messages.ts';
import { askedPath, isForm, planPath, routeOf } from '../src/contexts/library/ui/navigation.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-15');
const LOT: Lot = {
  ...{ id: '000000000001', holder: 'はると', wrapper: 'nisa-tsumitate' },
  ...{ quantity: 100_000, cost: 20_000 },
};
const SAVING: Lot = { ...LOT, plans: [{ amount: 50_000, day: 10, from: '2026-11' }] };
const PAID: Lot = { ...LOT, reinvests: [{ from: '2026-12' }] };
const fund = (lots: readonly Lot[] = [LOT], part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'asset', name: 'ほしぞら全世界株式', lots },
  asset: { type: 'fund', per: 10_000 },
  ...{ warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const YEARLY = {
  asset: { type: 'fund', per: 10_000, distribution: { day: 11, months: [12] } },
} as const;
const entry = (product: Product, part: Partial<ProductEntry> = {}): ProductEntry => ({
  ...{ id: 'p', vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
  ...part,
});
const read = (lot: Lot, part: Partial<PlanFields>, product = fund([lot])) =>
  toPlan({ ...planFields(product, lot), ...part }, product, lot, TODAY);

function device(start: Product) {
  const held = { product: start };
  const entries = createEntries({
    amend: (_id, decide) => {
      const decided = decide(held.product);
      if (typeof decided === 'string') return Promise.resolve(decided);
      held.product = decided;
      return Promise.resolve(null);
    },
    now: () => 5,
  });
  return { held, entries };
}
const askedIn = (product: Product, on?: string) => {
  const found = askedDates(product, TODAY).find((each) => on === undefined || each.on === on);
  if (!found) throw new Error('待っている日がない');
  return found;
};

describe('設定の入力', () => {
  it('はじめは、次に来る月から記録する', () => {
    expect(read(LOT, { saves: 'yes', amount: '50,000', day: '10' })).toEqual({
      plan: { amount: 50_000, day: 10, from: '2027-01' },
      settlesNextDay: false,
    });
    expect(read(LOT, { saves: 'yes', amount: '1', day: '25', settles: 'next' })).toEqual({
      plan: { amount: 1, day: 25, from: '2026-12' },
      settlesNextDay: true,
    });
  });

  it('さかのぼって選べる。買った日より前と、もう済んだ月は選べない', () => {
    const fields = { day: '10', settles: 'same' } as const;
    const months = (lot: Lot, part: Partial<Product> = {}) =>
      planMonths(fund([lot], part), lot, fields, TODAY).map(({ month }) => month);
    expect(months(LOT)).toHaveLength(25);
    expect(months({ ...LOT, boughtOn: day('2026-11-01') })[0]).toBe('2026-11');
    const rounds = [{ id: LOT.id, plan: { until: '2026-10', done: ['2026-12'] } }];
    expect(months(LOT, { rounds }).slice(0, 2)).toEqual(['2026-11', '2027-01']);
    expect(read(LOT, { saves: 'yes', amount: '1', from: '2026-10' })).toMatchObject({
      plan: { from: '2026-10' },
    });
  });

  it('何も替えなければ、前の設定のまま。替えたか、やめたら、次の月から', () => {
    expect(read(SAVING, {})).toEqual({ settlesNextDay: false });
    expect(read(SAVING, { amount: '30000' })).toMatchObject({
      plan: { amount: 30_000, day: 10, from: '2027-01' },
    });
    expect(read(SAVING, { saves: 'no' })).toMatchObject({ plan: { stopsAt: '2027-01' } });
  });

  it('再投資は、決算の月から選ぶ', () => {
    const fields = { reinvests: 'yes', paidDay: '20', paidMonths: [6, 12] } as const;
    const choices = reinvestMonths(fund(), LOT, fields, TODAY);
    expect(choices.map(({ month, on }) => `${month} ${on}`)).toEqual([
      ...['2025-12 2025-12-22', '2026-06 2026-06-22', '2026-12 2026-12-21'],
      ...['2027-06 2027-06-21', '2027-12 2027-12-20'],
    ]);
    expect(chosenMonth('', choices, TODAY)).toBe('2026-12');
    expect(read(LOT, fields)).toEqual({
      reinvest: { from: '2026-12' },
      distribution: { day: 20, months: [6, 12] },
      settlesNextDay: false,
    });
    expect(read(PAID, { reinvests: 'no' }, fund([PAID], YEARLY))).toMatchObject({
      reinvest: { stopsAt: '2027-12' },
    });
  });

  it.each([
    ['amount', { saves: 'yes', amount: '' }],
    ['amount', { saves: 'yes', amount: '0' }],
    ['amount', { saves: 'yes', amount: '1.5' }],
    ['paidMonths', { reinvests: 'yes' }],
  ] as const)('%s を直してもらう: %o', (mistake, part) => {
    expect(read(LOT, part)).toBe(mistake);
  });

  it('決めると保存され、見せていた間に変わっていたら断る', async () => {
    const { held, entries } = device(fund());
    const seen = seenPlan(held.product, LOT.id);
    const plan = read(LOT, { saves: 'yes', amount: '50000', from: '2026-11' });
    if (!seen || typeof plan === 'string') throw new Error('読めない');
    expect(await entries.setPlan('p', seen, plan)).toBeNull();
    expect(held.product.lots?.[0]?.plans).toHaveLength(1);
    expect(await entries.setPlan('p', seen, plan)).toBe('changed');
  });
});

describe('足りない日の値段', () => {
  it('同じ日の分をまとめ、直せない記録のものは出さない', () => {
    const product = fund([SAVING, { ...SAVING, id: '000000000002' }]);
    const vaults = [] as const;
    const found = askedAssets({ entries: [entry(product)], vaults }, TODAY);
    expect(found.map(({ asked }) => [asked.on, asked.rounds.length])).toEqual([
      ['2026-11-10', 2],
      ['2026-12-10', 2],
    ]);
    const locked = entry(product, { locked: 'newer' as unknown as ProductEntry['locked'] });
    expect(askedAssets({ entries: [locked], vaults }, TODAY)).toEqual([]);
  });

  it('値段と分配金を読む', () => {
    const plain = { on: TODAY, needsDistribution: false };
    const paid = { on: TODAY, needsDistribution: true };
    expect(toDatedPrice({ price: '25,000円', distribution: '' }, plain)).toEqual({
      ...{ on: TODAY, price: 25_000 },
    });
    expect(toDatedPrice({ price: '0', distribution: '' }, plain)).toBe('price');
    expect(toDatedPrice({ price: '25000', distribution: '' }, paid)).toBe('distribution');
    expect(toDatedPrice({ price: '25000', distribution: '25000' }, paid)).toBe('distribution');
    expect(toDatedPrice({ price: '25000', distribution: '0' }, paid)).toMatchObject({
      distribution: 0,
    });
  });

  it('入れると買い増しになり、2 度押しても 1 回分', async () => {
    const { held, entries } = device(fund([SAVING]));
    const seen = askedIn(held.product);
    const answer = { on: seen.on, price: 25_000 };
    expect(await entries.fillRounds('p', seen, answer, TODAY)).toBeNull();
    expect(await entries.fillRounds('p', seen, answer, TODAY)).toBe('changed');
    expect(heldLots(held.product)[0]?.quantity).toBe(120_000);
  });

  it('日付を直す・飛ばすことができる', async () => {
    const { held, entries } = device(fund([SAVING]));
    const seen = askedIn(held.product);
    expect(toMovedDate('2026-11-10', held.product, seen)).toBeUndefined();
    const moved = toMovedDate('2026-11-12', held.product, seen);
    expect(toMovedDate('2062-11-12', held.product, seen)).toBeUndefined();
    if (!moved) throw new Error('読めない');
    await entries.moveRounds('p', seen, moved, TODAY);
    const next = askedIn(held.product, '2026-11-12');
    const [round] = next.rounds;
    if (!round) throw new Error('回がない');
    await entries.skipRound('p', next, round, TODAY);
    expect(askedDates(held.product, TODAY).map(({ on }) => on)).toEqual(['2026-12-10']);
    expect(held.product.trades).toBeUndefined();
  });

  it('人が決めるのを待つ分には、わけを出す', () => {
    const rounds = [
      { id: LOT.id, plan: { moved: [{ month: '2026-11', on: day('2026-11-25'), tries: 11 }] } },
    ];
    const product = fund([{ ...SAVING, ...PAID, plans: SAVING.plans ?? [] }], {
      ...YEARLY,
      rounds,
    });
    expect(askedIn(product, '2026-11-25')).toMatchObject({ isStopped: true, blocked: [] });
    expect(askedIn(product, '2026-12-11').blocked).toEqual(['earlier-stopped']);
  });

  it('エージェントが 0 で済ませた再投資を、1 度だけ、もう一度頼める', async () => {
    const start = fund([PAID], YEARLY);
    const zero = [{ on: day('2026-12-11'), price: 25_000, distribution: 0 }];
    const result = fillRounds(start, zero, TODAY, 5);
    if ('problem' in result) throw new Error(result.problem);
    const product = editedByAgent(start, result.product, '架空', 5, undefined, result.empty);
    expect(uncheckedText(product)).toContain('買い増さなかった再投資 1 回');
    const { held, entries } = device(product);
    const round = { lotId: LOT.id, month: '2026-12' };
    const library = { entries };
    const note = createElement(AgentNote as unknown as FunctionComponent<object>, {
      ...{ library, entry: entry(product), disabled: false, onDone: () => undefined },
    });
    const shown = renderToStaticMarkup(note);
    expect(shown).toContain('はるとの分の、2026年12月の再投資は、分配金が 0 か');
    expect(shown).toContain('もう一度入れる');
    expect(shown).toContain('合っています');
    expect(await entries.reopenRound('p', round)).toBeNull();
    expect(await entries.reopenRound('p', round)).toBe('changed');
    expect(askedDates(held.product, TODAY).map(({ on }) => on)).toEqual(['2026-12-11']);
  });

  it('エージェントが変えた設定を、確かめる項目に出す', () => {
    const start = fund([LOT]);
    const after = fund([SAVING]);
    const product = editedByAgent(start, after, '架空', 5, undefined, [`plan:${LOT.id}`]);
    expect(uncheckedText(product)).toBe('持ち分 1 つ、積立・再投資の設定 1 つ');
  });

  it('買った日より前には直せない', () => {
    const product = fund([{ ...SAVING, boughtOn: day('2026-11-05') }]);
    expect(toMovedDate('2026-11-04', product, askedIn(product))).toBeUndefined();
    expect(toMovedDate('2026-11-05', product, askedIn(product))).toBe('2026-11-05');
  });
});

describe('見せる文', () => {
  it('書き出しに、設定と、積立で買ったことが入る', async () => {
    const { held, entries } = device(
      fund([{ ...SAVING, ...PAID, plans: SAVING.plans ?? [] }], YEARLY),
    );
    const seen = askedIn(held.product);
    await entries.fillRounds('p', seen, { on: seen.on, price: 25_000 }, TODAY);
    const { csv } = await exportedBy(
      exportProducts(personalOnly([{ id: 'p', product: held.product }]), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    expect(csv).toContain('積立 毎月 10 日に 50000 円（2026年11月の分から）');
    expect(csv).toContain('分配金を再投資（2026年12月の分から）');
    expect(csv).toContain('決算日 12月の 11 日');
    expect(csv).toContain('2026-11-10 積立で買った 20,000 口');
  });

  it('持ち分の重なりに、違う積立の額が出る', () => {
    const conflict: Conflict = { item: 'lot', key: `lot:${LOT.id}`, mine: SAVING, theirs: LOT };
    const text = sideText(conflict, 'mine', fund([SAVING]), fund());
    expect(text).toContain('積立 毎月 10 日に 50,000円');
  });

  it('画面のパス', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(routeOf(planPath(id, LOT.id))).toEqual({ screen: 'plan', id, lotId: LOT.id });
    expect(routeOf(askedPath(id, '2026-12-10'))).toEqual({
      ...{ screen: 'asked', id, on: '2026-12-10' },
    });
    expect([planPath(id, LOT.id), askedPath(id, '2026-12-10')].every(isForm)).toBe(true);
  });
});
