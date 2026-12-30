import { describe, expect, it } from 'vitest';
import { addMonths } from './calendar-date.ts';
import {
  actionOf,
  deadlinesOf,
  initialMonths,
  monthsBetween,
  nearestDeadline,
  nextDueOn,
  noticeDaysOf,
  shownDeadlines,
} from './deadlines.ts';
import type { Deadline, Product } from './product.ts';
import { date, id, product, warranty, without } from './test-support.ts';

const today = date('2026-12-27');
const deadline = (fields: Partial<Deadline> = {}): Deadline => ({
  ...{ id: id(41), name: '点検', action: 'renew', dueOn: date('2027-01-31'), months: 12 },
  ...fields,
});

it.each([
  ['2026-01-31', 1, '2026-02-28'],
  ['2028-01-31', 1, '2028-02-29'],
  ['2028-02-29', 12, '2029-02-28'],
  ['2028-02-29', 48, '2032-02-29'],
  ['2026-08-31', 1, '2026-09-30'],
  ['2026-12-15', 1, '2027-01-15'],
  ['2026-01-31', 0, '2026-01-31'],
  ['2100-01-31', 1, '2100-02-28'],
])('%s の %i か月後は %s', (from, months, to) => {
  expect(addMonths(date(from), months)).toBe(to);
});

describe('自動で続く期限', () => {
  const next = (dueOn: string, months: number | undefined, on: string) =>
    nextDueOn(
      { action: 'auto', dueOn: date(dueOn), ...(months !== undefined && { months }) },
      date(on),
    );

  it('今日以後のはじめの日を、いつも元の日から数える', () => {
    expect(next('2026-01-31', 1, '2026-02-01')).toBe('2026-02-28');
    expect(next('2026-01-31', 1, '2026-02-28')).toBe('2026-02-28');
    expect(next('2026-01-31', 1, '2026-03-01')).toBe('2026-03-31');
    expect(next('2026-01-10', 12, '2026-01-10')).toBe('2026-01-10');
    expect(next('2026-01-10', 12, '2026-01-11')).toBe('2027-01-10');
    expect(next('2020-03-15', 5, '2026-12-27')).toBe('2027-04-15');
  });

  it('まだ来ていなければ、そのまま', () => {
    expect(next('2027-05-01', 1, '2026-12-27')).toBe('2027-05-01');
  });

  it.each([undefined, 0, -1, 1.5, 1201])(
    '長さが %s なら進めず、手続きが要るものとする',
    (months) => {
      expect(next('2026-01-31', months, '2026-12-27')).toBe('2026-01-31');
      expect(actionOf({ action: 'auto', ...(months !== undefined && { months }) })).toBe('renew');
    },
  );
});

it('期限と保証を 1 つの並びにする。知らない動きは「終わるだけ」にし、終わりの決まらない保証は入れない', () => {
  const listed = deadlinesOf({
    ...product,
    deadlines: [deadline(), deadline({ id: id(42), action: 'pause' })],
    warranties: [
      warranty,
      { id: id(12), type: 'extended', endsOn: date('2031-03-13'), notice: [] },
    ],
  });
  expect(listed).toEqual([
    { ...deadline(), item: 'deadline' },
    { item: 'deadline', id: id(42), name: '点検', action: 'end', dueOn: '2027-01-31' },
    { item: 'warranty', id: id(11), name: 'メーカー保証', action: 'end', dueOn: '2027-03-13' },
    {
      ...{ item: 'warranty', id: id(12), name: '延長保証', action: 'end' },
      ...{ dueOn: '2031-03-13', notice: [] },
    },
  ]);
  expect(deadlinesOf(without(product, 'purchasedOn'))).toEqual([]);
});

it('画面には、手続きの要るものをいつも、自動は知らせるものだけ、終わるだけは過ぎるまで出す', () => {
  const past = date('2026-12-26');
  const shown = (fields: Partial<Product>) =>
    shownDeadlines({ ...product, warranties: [], ...fields }, today).map(
      ({ name, dueOn, daysLeft }) => [name, dueOn, daysLeft],
    );
  const deadlines = [
    deadline({ id: id(1), name: 'い', dueOn: today, action: 'end' }),
    deadline({ id: id(2), name: 'あ', dueOn: today }),
    deadline({ id: id(3), name: '過ぎた更新', dueOn: past }),
    deadline({ id: id(4), name: '終わった', dueOn: past, action: 'end' }),
    deadline({ id: id(5), name: '静かな自動', dueOn: past, action: 'auto' }),
    deadline({ id: id(6), name: '知らせる自動', dueOn: past, action: 'auto', notice: [7] }),
  ];
  expect(shown({ deadlines })).toEqual([
    ['過ぎた更新', '2026-12-26', -1],
    ['あ', '2026-12-27', 0],
    ['い', '2026-12-27', 0],
    ['知らせる自動', '2027-12-26', 364],
  ]);
  expect(shown({ deadlines, disposedOn: today })).toEqual([]);
  expect(shown({ deadlines, deletedAt: 1 })).toEqual([]);
});

it.each<[string, string | undefined, Partial<Deadline>, readonly number[]]>([
  ['選んだ値が、何よりも先', 'contract', { action: 'auto', notice: [7, 30, 7] }, [30, 7]],
  ['知らせないことを選んだ', 'person', { notice: [] }, []],
  ['使えない値は除く', undefined, { notice: [-1, 1.5, 1e9, 1] }, [1]],
  ['自動', 'car', { action: 'auto', name: '車検' }, []],
  ['長さのない自動は、手続きが要るもの', 'car', { action: 'auto', months: 0 }, [90, 30, 7]],
  ['契約', 'contract', {}, []],
  ['人は、名前より先', 'person', { name: '車検' }, [365, 180, 90]],
  ['車検', 'car', { name: '次の車検' }, [180, 90, 30, 7]],
  ['そのほか', undefined, {}, [90, 30, 7]],
  ['知らない種類は、製品と同じ', 'constructor', {}, [90, 30, 7]],
])('知らせる日: %s', (_name, kind, fields, days) => {
  expect(noticeDaysOf(kind === undefined ? {} : { kind }, deadline(fields))).toEqual(days);
});

it('はじめに入れる長さを、名前と種類で決める', () => {
  expect(initialMonths('car', '車検')).toBe(24);
  expect(initialMonths('home', '給湯器の点検')).toBe(12);
  expect(initialMonths('contract', '更新')).toBe(12);
  expect(initialMonths('person', '免許')).toBe(60);
  expect(initialMonths('product', '交換')).toBeUndefined();
});

it.each([
  ['2026-01-31', '2026-02-28', 1],
  ['2026-01-31', '2028-01-31', 24],
  ['2026-01-10', '2026-12-25', 11],
  ['2026-01-25', '2026-03-01', 1],
  ['2026-01-10', '2026-01-12', 1],
  ['2026-01-10', '2026-01-10', undefined],
])('%s から %s までの長さは %s か月', (from, to, months) => {
  expect(monthsBetween(date(from), date(to))).toBe(months);
});

it('いちばん近い期限は、手続きの要るものなら過ぎていても、ほかは今日から後のものだけから選ぶ', () => {
  const nearest = (...deadlines: Deadline[]) =>
    nearestDeadline({ ...product, warranties: [], deadlines }, today);
  const [past, soon, later] = [date('2026-12-26'), date('2026-12-28'), date('2027-03-01')];
  const ended = deadline({ id: id(1), name: '終わった', dueOn: past, action: 'end' });
  const ending = deadline({ id: id(2), name: '今日で終わる', dueOn: today, action: 'end' });
  const overdue = deadline({ id: id(3), name: '過ぎた更新', dueOn: past });
  const coming = deadline({ id: id(4), name: '次の更新', dueOn: soon });
  const far = deadline({ id: id(5), name: '先の更新', dueOn: later });
  const auto = deadline({ id: id(6), name: '自動', dueOn: past, action: 'auto', months: 1 });

  expect(nearest()).toBeUndefined();
  expect(nearest(ended)).toBeUndefined();
  expect(nearest(ended, far, coming)).toEqual({ name: '次の更新', dueOn: soon, action: 'renew' });
  expect(nearest(coming, ending)).toEqual({ name: '今日で終わる', dueOn: today, action: 'end' });
  expect(nearest(ending, overdue, coming)).toMatchObject({ name: '過ぎた更新', dueOn: past });
  // 自動で続くものは、次に来る日で比べる
  expect(nearest(far, auto)).toMatchObject({ name: '自動', dueOn: '2027-01-26' });
  // 同じ日なら、先に入れたほう
  expect(nearest(coming, { ...coming, name: '同じ日' })).toMatchObject({ name: '次の更新' });
  expect(nearestDeadline(product, today)).toMatchObject({ name: 'メーカー保証' });
  expect(
    nearestDeadline({ ...product, deadlines: [coming], disposedOn: today }, today),
  ).toBeUndefined();
});
