// 買い増しを足さずに済ませた再投資を、もう一度入れる流れを壊しにいく。値は架空のもの
import { describe, expect, it } from 'vitest';
import { editedByAgent, markChecked, uncheckedItems } from './agent-mark.ts';
import { removeLot } from './asset-record.ts';
import { roundKey, roundOfKey } from './items.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import {
  type DatedPrice,
  emptyRounds,
  fillRounds,
  reopenRound,
  roundTradeId,
  setPlan,
  skipRound,
} from './round-record.ts';
import { dueRounds, openRoundOf, pastDates } from './round.ts';
import { careIdOf, date, fund } from './test-support.ts';
import { removeTrade } from './trade-record.ts';

const NOW = 2000;
const TODAY = date('2027-01-10');
const [HARUTO, MIO] = [careIdOf(1), careIdOf(2)];
const LOTS = [HARUTO, MIO];
const MONTHS = ['2026-03', '2026-06', '2026-09', '2026-12'];
const START: Product = {
  ...fund,
  asset: { type: 'fund', per: 10_000, distribution: { day: 20, months: [3, 6, 9, 12] } },
  lots: LOTS.map((id) => ({ id, quantity: 100_000, reinvests: [{ from: '2026-03' }] })),
};

const editable = (product: Product): Product => {
  expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
  return product;
};

/** 乱数の種を決めて、落ちたら同じ並びで試せるようにする */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}

/** 人が決めたので、印がなくなってもよいもの */
interface Decided {
  readonly confirmed: Set<string>;
  readonly skipped: Set<string>;
  readonly removed: Set<string>;
  readonly marked: Set<string>;
}

const monthKey = (lotId: string, month: string) => roundKey({ lotId, month });

function step(
  product: Product,
  pick: (below: number) => number,
  decided: Decided,
  withTerms: boolean,
): Product {
  const kind = pick(withTerms ? 9 : 8);
  if (kind <= 3) {
    // エージェントが、頼まれた日を古い順に入れる。0、1 口に足りない、足りる、値段がない
    const dates = pastDates(product, TODAY).slice(0, 1 + pick(4));
    const answers = dates.map(({ on }): DatedPrice => {
      const how = pick(4);
      return how === 3
        ? { on }
        : { on, price: 20_000, distribution: how === 0 ? 0 : how === 1 ? 0.0001 : 100 };
    });
    const filled = fillRounds(product, answers, TODAY, NOW);
    if ('problem' in filled) return product;
    for (const key of filled.empty) decided.marked.add(key);
    return editedByAgent(product, filled.product, '架空', NOW, undefined, filled.empty);
  }
  if (kind <= 5) {
    const open = emptyRounds(product).filter(({ on }) => on !== undefined);
    const round = open[pick(open.length || 1)];
    if (!round) return product;
    const after = reopenRound(product, round, NOW + 1);
    return typeof after === 'string' ? product : after;
  }
  if (kind === 6) {
    const due = dueRounds(product, TODAY);
    const round = due[pick(due.length || 1)];
    if (!round) return product;
    decided.skipped.add(monthKey(round.lotId, round.month));
    const after = skipRound(product, round, NOW);
    return typeof after === 'string' ? product : after;
  }
  if (kind === 7) {
    const what = pick(6);
    if (what === 0) {
      for (const key of uncheckedItems(product)) decided.confirmed.add(key);
      return markChecked(product);
    }
    if (what === 1) {
      const lotId = LOTS[pick(2)] ?? '';
      // 持ち分を消すのも、人が決めたこと。もう片方の変更で持ち分が戻っても、印は戻らない
      for (const month of MONTHS) decided.skipped.add(monthKey(lotId, month));
      return removeLot(product, lotId, NOW);
    }
    const trades = product.trades ?? [];
    const trade = trades[pick(trades.length || 1)];
    if (what === 2 && trade) {
      decided.removed.add(trade.id);
      const after = removeTrade(product, trade.id, NOW);
      return typeof after === 'string' ? product : after;
    }
    return product;
  }
  // 設定を替える
  const lotId = LOTS[pick(2)] ?? '';
  const from = MONTHS[pick(MONTHS.length)] ?? '';
  const reinvest = pick(2) === 0 ? { from } : { stopsAt: from };
  // やめると決めた月から後は、人が決めたもの
  if ('stopsAt' in reinvest) {
    for (const month of MONTHS) if (month >= from) decided.skipped.add(monthKey(lotId, month));
  }
  const after = setPlan(product, lotId, { reinvest, settlesNextDay: false }, NOW);
  return typeof after === 'string' ? product : after;
}

/** 1 か月に買い増しは 1 つまでで、印の付いた回は、わけがなければなくならない */
/** @param mode 1 台で使っている / 合わせた直後 / 合わせた後に続けて使う */
function check(
  product: Product,
  decided: Decided,
  label: string,
  mode: 'one' | 'merged' | 'after' = 'one',
): void {
  editable(product);
  const trades = product.trades ?? [];
  const slots = trades.map(({ lotId, on }) => `${lotId} ${on.slice(0, 7)}`);
  expect(new Set(slots).size, `${label} 1 か月に 2 つ`).toBe(slots.length);
  const unchecked = uncheckedItems(product);
  // 買い増しのある回は、もう頼まず、足さなかったという印もない。持ち分のない印もない
  for (const lot of product.lots ?? []) {
    for (const month of MONTHS) {
      const id = roundTradeId({ kind: 'reinvest', lotId: lot.id, month });
      if (!trades.some((trade) => trade.id === id)) continue;
      const open = openRoundOf(product, lot, 'reinvest', month);
      // 2 台がそれぞれ入れ直すと、買い増しがあっても、もう 1 度頼むことがある。入れても増えない
      if (mode === 'one') expect(open, `${label} ${lot.id} ${month} を、また頼む`).toBeUndefined();
      if (mode !== 'after') expect(unchecked, label).not.toContain(monthKey(lot.id, month));
    }
  }
  for (const { lotId } of unchecked.flatMap((key) => roundOfKey(key) ?? [])) {
    expect(
      product.lots?.map(({ id }) => id),
      `${label} 持ち分のない印`,
    ).toContain(lotId);
  }
  for (const lot of product.lots ?? []) {
    for (const month of MONTHS) {
      const key = monthKey(lot.id, month);
      if (!decided.marked.has(key) || unchecked.includes(key)) continue;
      const id = roundTradeId({ kind: 'reinvest', lotId: lot.id, month });
      const isExplained =
        decided.confirmed.has(key) ||
        decided.skipped.has(key) ||
        decided.removed.has(id) ||
        trades.some((trade) => trade.id === id) ||
        openRoundOf(product, lot, 'reinvest', month) !== undefined;
      expect(isExplained, `${label} ${key} の印が黙って消えた`).toBe(true);
    }
  }
}

const newDecided = (): Decided => ({
  confirmed: new Set(),
  skipped: new Set(),
  removed: new Set(),
  marked: new Set(),
});

function play(seed: number, withTerms: boolean): void {
  const pick = random(seed * 7919 + 13);
  const decided = newDecided();
  const run = (from: Product, count: number, mode: 'one' | 'after' = 'one') => {
    let after = from;
    for (let index = 0; index < count; index += 1) {
      after = step(after, pick, decided, withTerms);
      check(after, decided, `seed ${String(seed)}`, mode);
    }
    return after;
  };
  const base = run(START, pick(8));
  const mine = run(base, 1 + pick(6));
  const theirs = run(base, 1 + pick(6));
  for (const [left, right] of [
    [mine, theirs],
    [theirs, mine],
  ] as const) {
    const result = mergeProducts({ base, mine: left, theirs: right });
    if (result.status !== 'merged') continue;
    check(result.product, decided, `seed ${String(seed)} 合わせた後`, 'merged');
    // 合わせた後も、続けて使える
    run(result.product, 3, 'after');
  }
}

describe('2 台で、乱数の操作を混ぜる', () => {
  // 設定を替える操作は、下の「片方で設定をやめる」の形を除くため、入れない
  it('どちらの順で合わせても、1 か月に 1 つで、印の付いた回は黙って消えない', () => {
    for (let seed = 1; seed <= 600; seed += 1) play(seed, false);
  });

  it('1 台で設定も替えながら使っても、同じ', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const pick = random(seed * 104_729 + 1);
      const decided = newDecided();
      let product = START;
      for (let index = 0; index < 30; index += 1) {
        product = step(product, pick, decided, true);
        check(product, decided, `seed ${String(seed)}`);
      }
    }
  });
});

/** `again` を知らない前の版が、同じ記録を書いた形 */
describe('前の版の端末と混ざる', () => {
  const marked = (): Product => {
    const filled = fillRounds(
      START,
      [{ on: date('2026-03-23'), price: 20_000, distribution: 0 }],
      TODAY,
      NOW,
    );
    if ('problem' in filled) throw new Error(filled.problem);
    return editedByAgent(START, filled.product, '架空', NOW, undefined, filled.empty);
  };

  it('入れ直した後に、前の版が残した again が戻っても、買い増しは増えない', () => {
    const reopened = reopenRound(marked(), { lotId: HARUTO, month: '2026-03' }, NOW);
    if (typeof reopened === 'string') throw new Error(reopened);
    const answer = [{ on: date('2026-03-23'), price: 20_000, distribution: 100 }];
    const filled = fillRounds(reopened, answer, TODAY, NOW);
    if ('problem' in filled) throw new Error(filled.problem);
    // 前の版は知らない項目を残すので、合わせると again が戻ることがある
    const revived = { ...filled.product, rounds: reopened.rounds ?? [] };
    const again = fillRounds(revived, answer, TODAY, NOW);
    if ('problem' in again) throw new Error(again.problem);
    expect(editable(again.product).trades).toEqual(filled.product.trades);
    expect(pastDates(again.product, TODAY)).toEqual(pastDates(filled.product, TODAY));
  });

  it('前の版が持ち分を消して残した印は、出さず、次に書くと外れる', () => {
    const before = marked();
    const gone = editable({
      ...before,
      lots: (before.lots ?? []).filter(({ id }) => id !== HARUTO),
    });
    expect(emptyRounds(gone).map(({ lotId }) => lotId)).toEqual([MIO]);
    const written = editedByAgent(gone, gone, '架空', NOW);
    expect(uncheckedItems(written)).toEqual([monthKey(MIO, '2026-03')]);
  });
});

describe('順を飛ばして済ませた月', () => {
  it('前の月を残して済んだ月も、もう一度頼める', () => {
    const reinvest = { done: ['2026-06'], again: ['2026-06'] };
    const product = editable({ ...START, rounds: [{ id: HARUTO, reinvest }] });
    const [lot] = product.lots ?? [];
    if (!lot) throw new Error('持ち分がない');
    expect(openRoundOf(product, lot, 'reinvest', '2026-06')?.on).toBe('2026-06-22');
  });
});

describe('もう一度頼んだ月を飛ばす', () => {
  it('片方が飛ばしたら、合わせても、また頼まない', () => {
    const reinvest = { until: '2026-12', again: ['2026-03'] };
    const base = editable({ ...START, rounds: [{ id: HARUTO, reinvest }] });
    const [round] = dueRounds(base, TODAY).filter(({ lotId }) => lotId === HARUTO);
    if (!round) throw new Error('回がない');
    const skipped = skipRound(base, round, NOW);
    if (typeof skipped === 'string') throw new Error(skipped);
    const other = { ...base, place: '棚' };
    for (const [mine, theirs] of [
      [skipped, other],
      [other, skipped],
    ] as const) {
      const result = mergeProducts({ base, mine, theirs });
      if (result.status !== 'merged') throw new Error(result.status);
      const open = dueRounds(editable(result.product), TODAY);
      expect(open.filter(({ lotId }) => lotId === HARUTO)).toEqual([]);
    }
  });
});

describe('細工した記録', () => {
  const months = Array.from(
    { length: 3000 },
    (_, index) =>
      `${String(2100 + Math.floor(index / 12))}-${String((index % 12) + 1).padStart(2, '0')}`,
  );

  it.each([
    ['ずっと先の月', months, '2999-12'],
    ['同じ月の重なり', Array.from({ length: 3000 }, () => '2026-03'), '2999-12'],
    ['until がない', months, undefined],
  ])('何千個の again と done があっても、止まらない (%s)', { timeout: 3000 }, (_, again, until) => {
    const reinvest = { ...(until !== undefined && { until }), again, done: months };
    const product = editable({ ...START, rounds: LOTS.map((id) => ({ id, reinvest })) });
    expect(dueRounds(product, TODAY).length).toBeLessThanOrEqual(24);
    expect(pastDates(product, TODAY).length).toBeLessThanOrEqual(12);
  });

  it('設定も何千個あっても、止まらない', { timeout: 3000 }, () => {
    const reinvests = months.slice(0, 1000).map((from) => ({ from }));
    const product = editable({
      ...START,
      lots: [{ id: HARUTO, quantity: 1, reinvests }],
      rounds: [{ id: HARUTO, reinvest: { until: '2999-12', again: months.slice(0, 1000) } }],
    });
    expect(dueRounds(product, TODAY)).toEqual([]);
  });

  it('何千個の印があっても、確かめる回を数え終わる', { timeout: 3000 }, () => {
    const unchecked = months.slice(0, 1000).map((month) => monthKey(HARUTO, month));
    const product = editable({
      ...START,
      rounds: [{ id: HARUTO, reinvest: { until: '2999-12' } }],
      agent: { name: '架空', at: NOW, action: 'edited', unchecked },
    });
    expect(emptyRounds(product)).toHaveLength(1000);
  });
});
