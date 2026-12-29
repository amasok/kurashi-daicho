import { describe, expect, it } from 'vitest';
import {
  addEntry,
  removeDeadline,
  removeHistory,
  removePayment,
  replaceEntry,
  replaceHistory,
  withNotice,
} from './entries.ts';
import { historyOf } from './history.ts';
import { type HistoryEntry, MAX_DEADLINES, parseProduct, type Product } from './product.ts';
import { date, everything, id, product } from './test-support.ts';

const NOW = 9000;
const isReadable = (made: Product) =>
  parseProduct(JSON.stringify(made)).status === 'editable' && made.editedAt === NOW;

/** 2 台が別々に「更新した」を押した */
const twin = (number: number, on: string): HistoryEntry => ({
  id: id(number),
  on: date(on),
  deadlineId: id(41),
  previousDueOn: date('2027-01-31'),
  amount: 98_000,
});

describe('期限・支払い・記録を足す、直す、消す', () => {
  it('並びがなければ作り、最後の 1 つを消したら並びごとなくす', () => {
    const deadline = { id: id(41), name: '点検', action: 'renew', dueOn: date('2027-02-01') };
    const added = addEntry(product, 'deadline', deadline, NOW) as Product;
    expect(added.deadlines).toEqual([deadline]);
    expect(isReadable(added)).toBe(true);
    const removed = removeDeadline(added, id(41), NOW);
    expect(removed).not.toHaveProperty('deadlines');
    expect(isReadable(removed)).toBe(true);
  });

  it('上限に達していたら、足さない', () => {
    const deadlines = Array.from({ length: MAX_DEADLINES }, (_, index) => ({
      ...{ id: id(100 + index), name: '点検', action: 'end', dueOn: date('2027-02-01') },
    }));
    const [deadline] = deadlines;
    if (!deadline) throw new Error('期限がない');
    expect(addEntry({ ...product, deadlines }, 'deadline', deadline, NOW)).toBe(
      'too-many-deadlines',
    );
  });

  it('直すと、空にした項目は消え、知らない項目は残り、確かめたことになる', () => {
    const base = {
      ...everything,
      deadlines: everything.deadlines?.map((found) => ({ ...found, garage: '架空の工場' })),
      agent: {
        ...{ name: '手伝い', at: 1, action: 'added' },
        unchecked: [`deadline:${id(41)}`, `deadline:${id(42)}`],
      },
    } as Product;
    const edited = replaceEntry(
      base,
      'deadline',
      { id: id(41), name: '点検', action: 'end', dueOn: date('2027-03-01') },
      NOW,
    );
    expect(edited.deadlines?.[0]).toEqual({
      ...{ id: id(41), name: '点検', action: 'end', dueOn: '2027-03-01' },
      garage: '架空の工場',
    });
    expect(edited.agent?.unchecked).toEqual([`deadline:${id(42)}`]);
  });

  it('期限を消すと、一緒に払う支払いだけが切り離され、更新の記録は残る', () => {
    const removed = removeDeadline(everything, id(42), NOW);
    expect(removed.deadlines?.map((found) => found.id)).toEqual([id(41)]);
    expect(removed.payments?.[0]).toEqual({ id: id(51), name: '任意保険' });
    expect(removed.history).toEqual(everything.history);
    expect(isReadable(removed)).toBe(true);
  });

  it('支払いを消すと、金額だけの記録は消え、更新と一緒の額は 1 回の額として残る', () => {
    const renewal = { ...twin(63, '2027-01-20'), paymentId: id(51), every: 24 };
    const base = { ...everything, history: [...(everything.history ?? []), renewal] };
    const removed = removePayment(base, id(51), NOW);
    expect(removed.payments?.map((found) => found.id)).toEqual([id(52)]);
    expect(removed.history?.map((found) => found.id)).toEqual([id(62), id(63)]);
    expect(removed.history?.[1]).toEqual(twin(63, '2027-01-20'));
    expect(isReadable(removed)).toBe(true);
  });

  it('2 台が入れた同じ記録は、直しても消しても、隠れているほうが出てこない', () => {
    const other = { id: id(65), on: date('2026-01-01'), note: '別の記録' };
    const history = [twin(64, '2027-01-21'), twin(63, '2027-01-20'), other];
    const base = { ...product, history };
    expect(historyOf(base).map((entry) => entry.id)).toEqual([id(65), id(63)]);
    expect(removeHistory(base, id(63), NOW).history).toEqual([other]);
    const fixed = { ...twin(63, '2027-01-20'), amount: 89_000 };
    expect(replaceHistory(base, fixed, NOW)).toMatchObject({ history: [fixed, other] });
  });

  it('見えているほかの記録と同じになる直しは断り、どちらも残す', () => {
    const price = (n: number, on: string, amount: number) => ({
      ...{ id: id(n), on: date(on), paymentId: id(51), amount, every: 1 },
    });
    const [one, two] = [price(66, '2026-01-01', 900), price(67, '2026-02-01', 900)];
    const base = { ...product, history: [one, two] };
    for (const [from, to] of [
      [one, two],
      [two, one],
    ] as const) {
      expect(replaceHistory(base, { ...from, on: to.on }, NOW)).toBe('same-history');
    }
    const moved = { ...two, on: date('2026-01-02') };
    expect(replaceHistory(base, moved, NOW)).toMatchObject({ history: [one, moved] });
  });

  it('知らせる時期は、期限でも保証でも変えられ、初めの値に戻せる', () => {
    const muted = withNotice(everything, { item: 'warranty', id: id(11) }, [], NOW);
    expect(muted.warranties[0]?.notice).toEqual([]);
    expect(muted.warranties[0]?.months).toBe(12);
    const reset = withNotice(muted, { item: 'deadline', id: id(42) }, undefined, NOW);
    expect(reset.deadlines?.[1]).not.toHaveProperty('notice');
    expect(isReadable(reset)).toBe(true);
  });
});
