// 契約の解約と、記録の直しを、壊しにいく側のテスト (docs/stage-6.md の「契約の解約」)。名前は架空のもの
import { describe, expect, it } from 'vitest';
import { namesDueToday, reminderDays } from '../reminder/index.ts';
import { parseProduct as parsePrevious } from './before-place.fixture.ts';
import { nearestDeadline, shownDeadlines } from './deadlines.ts';
import { disposalOf } from './disposal.ts';
import { removeHistory, replaceHistory } from './entries.ts';
import { historyOf, twinsOf } from './history.ts';
import { mergeProducts, type Side } from './merge.ts';
import { paidEstimate, payingOf, totalsOf } from './money.ts';
import { type HistoryEntry, parseProduct, type Product } from './product.ts';
import { date, id, product } from './test-support.ts';

const TODAY = date('2026-12-27');
const NOW = Date.UTC(2026, 11, 27, 3);
const FEE = id(51);
const contract: Product = {
  ...product,
  kind: 'contract',
  warranties: [],
  deadlines: [{ id: id(41), name: '更新', action: 'auto', dueOn: TODAY, months: 1, notice: [0] }],
  payments: [{ id: FEE, name: '月額' }],
  history: [{ id: id(61), on: date('2026-10-27'), paymentId: FEE, amount: 1000, every: 1 }],
};
const ended = (on: string, note?: string): Product => ({
  ...contract,
  disposedOn: date(on),
  ...(note !== undefined && { disposal: { note } }),
});

describe('解約した契約', () => {
  it('期限・通知の日・今日の名前・お金の合計から外れる', () => {
    expect(reminderDays([contract], NOW)).not.toEqual([]);
    const gone = ended('2026-12-27');
    expect(reminderDays([gone], NOW)).toEqual([]);
    expect(namesDueToday(gone, NOW)).toEqual([]);
    expect(shownDeadlines(gone, TODAY)).toEqual([]);
    expect(nearestDeadline(gone, TODAY)).toBeUndefined();
    expect(payingOf(gone, TODAY)).toEqual([]);
    expect(totalsOf([gone], TODAY)).toEqual({ monthly: 0, yearly: 0 });
  });

  it.each([
    ['2026-10-27', 0],
    ['2026-10-28', 1000],
    ['2026-11-27', 1000],
    ['2026-11-28', 2000],
    ['2026-12-27', 2000],
  ])('%s に解約すると、払った額の目安は、その前の日まで', (on, paid) => {
    expect(paidEstimate(ended(on), { id: FEE, name: '月額' }, TODAY)).toBe(paid);
  });
});

const merge = (mine: Product, theirs: Product, base = contract, side?: Side) => {
  const first = mergeProducts({ base, mine, theirs });
  if (first.status !== 'conflicted' || side === undefined) return first;
  const choices = Object.fromEntries(first.conflicts.map(({ key }) => [key, side]));
  return mergeProducts({ base, mine, theirs }, choices);
};

describe('2 台の重なり', () => {
  it('別々の日とメモで解約したら、どちらも人に選んでもらい、選んだほうが残る', () => {
    const [mine, theirs] = [ended('2026-12-01', 'こちら'), ended('2026-12-02', 'あちら')];
    const asked = merge(mine, theirs);
    if (asked.status !== 'conflicted') throw new Error(asked.status);
    expect(asked.conflicts.map(({ item }) => item).sort()).toEqual(['disposal', 'disposedOn']);
    for (const side of ['mine', 'theirs'] as const) {
      const chosen = { mine, theirs }[side];
      expect(merge(mine, theirs, contract, side)).toMatchObject({
        status: 'merged',
        product: { disposedOn: chosen.disposedOn, disposal: chosen.disposal },
      });
    }
  });

  it('同じ日で、片方だけがメモを書いたら、メモが残る', () => {
    const [plain, noted] = [ended('2026-12-01'), ended('2026-12-01', 'メモ')];
    for (const result of [merge(plain, noted), merge(noted, plain)]) {
      expect(result).toMatchObject({ status: 'merged', product: { disposal: { note: 'メモ' } } });
    }
  });

  it('片方が解約し、片方が名前と金額を直したら、両方が残る', () => {
    const edited: Product = {
      ...contract,
      name: '新しい名前',
      history: [{ ...(contract.history?.[0] as HistoryEntry), amount: 1200 }],
    };
    expect(merge(ended('2026-12-01', 'メモ'), edited)).toMatchObject({
      status: 'merged',
      product: {
        ...{ name: '新しい名前', disposedOn: '2026-12-01', disposal: { note: 'メモ' } },
        history: [{ amount: 1200 }],
      },
    });
  });

  it('v0.1.0 の写しで何度読み書きしても、解約の日とメモと知らない項目は残る', () => {
    const from = { ...ended('2026-12-01', '乗り換え'), later: { a: 1 } };
    let text = JSON.stringify(from);
    for (let turn = 0; turn < 3; turn += 1) {
      const read = parsePrevious(text);
      if (read.status !== 'editable') throw new Error(read.status);
      text = JSON.stringify({ ...read.product, editedAt: turn });
    }
    const now = parseProduct(text);
    expect(now).toEqual({ status: 'editable', product: { ...from, editedAt: 2 } });
    expect(now.status === 'editable' && disposalOf(now.product)).toEqual({ note: '乗り換え' });
  });
});

/** 同じ種なら、同じ並びになる乱数 */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) | 0;
    return (state >>> 8) % below;
  };
}

type Content = Omit<HistoryEntry, 'id'>;
function content(next: (below: number) => number): Content {
  const common = {
    on: date(next(2) === 0 ? '2026-10-01' : '2026-10-02'),
    ...{ paymentId: FEE, amount: next(2) === 0 ? 990 : 1190, every: 1 },
  };
  return next(4) === 0
    ? { ...common, deadlineId: id(41), previousDueOn: date('2026-10-01') }
    : common;
}

it('直しと消しを乱数で繰り返しても、直した記録の隠れた同じもののほかは、消えない', () => {
  const lost: unknown[] = [];
  for (let seed = 1; seed <= 4000; seed += 1) {
    const next = random(seed);
    const ids = Array.from({ length: 6 }, (_, index) => id(100 + index)).sort(() => next(3) - 1);
    let current: Product = {
      ...contract,
      history: ids.map((found) => ({ id: found, ...content(next) })),
    };
    for (let turn = 0; turn < 8; turn += 1) {
      const shown = historyOf(current);
      const target = shown[next(shown.length || 1)];
      if (!target) break;
      const twins = twinsOf(current, target.id);
      const isRemoving = next(4) === 0;
      const after = isRemoving
        ? removeHistory(current, target.id, turn)
        : replaceHistory(current, { id: target.id, ...content(next) }, turn);
      if (after === 'same-history') continue;
      const left = new Set((after.history ?? []).map((entry) => entry.id));
      const gone = (current.history ?? []).filter((entry) => !left.has(entry.id));
      const allowed = [...twins, ...(isRemoving ? [target.id] : [])];
      if (gone.some((entry) => !allowed.includes(entry.id))) lost.push({ seed, turn, gone });
      // 直しでは、見えていたものが、隠れることもない
      const visible = new Set(historyOf(after).map((entry) => entry.id));
      if (!isRemoving && shown.some((entry) => !visible.has(entry.id))) lost.push({ seed, turn });
      current = after;
    }
  }
  expect(lost).toEqual([]);
});
