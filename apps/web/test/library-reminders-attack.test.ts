// 「きょうのリマインダー」と入力の決まりを、日付の境目で確かめる。中身は架空のもの
import type { Schedule } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { doableRound, isOver, listToday } from '../src/contexts/library/application/reminders.ts';
import {
  firstSchedule,
  isPast,
  scheduleInput,
  toSchedule,
} from '../src/contexts/library/application/schedule-input.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';

const at = (text: string) => Date.parse(`${text}+09:00`);

const todo = (schedule: Partial<Schedule>, id = 'water'): ProductEntry =>
  ({
    id,
    vaultId: 'home',
    product: {
      kind: 'todo',
      name: '植木に水をやる',
      editedAt: 0,
      schedule: {
        ...{ repeat: 'daily', time: '08:00', from: at('2026-01-01T00:00'), again: 0 },
        to: ['hanako'],
        ...schedule,
      },
    },
  }) as unknown as ProductEntry;

const todayOf = (entry: ProductEntry, now: number, done: Record<string, number> = {}) =>
  listToday([entry], 'hanako', done, now).map(({ round }) => round);

describe('日本の日付の境目', () => {
  const midnight = todo({ time: '00:00' });

  it('23:59 には明日の 0:00 を出さず、0:00 になったら出す', () => {
    const done = { 'home water': at('2026-12-28T00:00') };
    expect(todayOf(midnight, at('2026-12-28T23:59'), done)).toEqual([]);
    expect(todayOf(midnight, at('2026-12-29T00:00'), done)).toEqual([at('2026-12-29T00:00')]);
  });

  it('朝 9 時より前 (世界の時刻では前の日) でも、日本の今日の回を出す', () => {
    const done = { 'home water': at('2026-12-27T23:45') };
    expect(todayOf(todo({ time: '23:45' }), at('2026-12-28T00:00'), done)).toEqual([
      at('2026-12-28T23:45'),
    ]);
  });

  it.each([
    ['2027-02-28', true],
    ['2028-02-28', false],
    ['2028-02-29', true],
    ['2027-04-30', true],
    ['2027-03-30', false],
  ])('毎月 31 日は、%s に出る: %s', (date, shown) => {
    const entry = todo({ repeat: 'monthly', day: 31 });
    // 前の月の分は済んでいる
    const done = { 'home water': at(`${date}T00:00`) };
    expect(todayOf(entry, at(`${date}T07:00`), done)).toEqual(shown ? [at(`${date}T08:00`)] : []);
  });

  it('大みそかの 23 時台に開いた登録は、年をまたいだ 0 時になる', () => {
    expect(firstSchedule('hanako', at('2026-12-31T23:30'))).toMatchObject({
      ...{ date: '2027-01-01', time: '00:00', day: 1, weekdays: [5] },
    });
  });

  it('1 回だけのものは、ちょうどその時刻には、もう過ぎている', () => {
    const input = {
      ...scheduleInput(undefined),
      ...{ date: '2026-12-28', time: '08:00', to: 'all' as const },
    };
    expect(isPast(input, at('2026-12-28T07:59'))).toBe(false);
    expect(isPast(input, at('2026-12-28T08:00'))).toBe(true);
  });
});

describe('壊れた決まりと、知らない決まり', () => {
  it.each([
    { repeat: 'yearly' },
    { time: '' },
    { time: '08:07' },
    { repeat: 'weekly', weekdays: [9] },
    { repeat: 'monthly', day: 0 },
    { repeat: 'once' },
    { from: -1 },
    { again: 99 },
    { to: [] },
  ])('%j は、一覧を止めずに、出さないだけ', (part) => {
    const entry = todo(part);
    const now = at('2026-12-28T09:00');
    expect(todayOf(entry, now)).toEqual([]);
    expect(doableRound(entry, {}, now)).toBeUndefined();
    expect(isOver(entry, {}, now)).toBe(false);
  });

  it('知らない項目は、時刻を変えても残す', () => {
    const before = { ...todo({}).product.schedule, sound: 'bell' } as unknown as Schedule;
    const changed = toSchedule(
      { ...scheduleInput(before), time: '09:00' },
      before,
      at('2026-12-28T09:00'),
    );
    expect(changed).toMatchObject({ sound: 'bell', time: '09:00' });
  });

  it('繰り返しを替えたら、前の繰り返しの項目を残さない', () => {
    const before = todo({ repeat: 'weekly', weekdays: [1], day: 31, hidesText: true }).product
      .schedule;
    const changed = toSchedule(
      { ...scheduleInput(before), repeat: 'daily', showsText: true },
      before,
      at('2026-12-28T09:00'),
    );
    expect(changed).not.toHaveProperty('weekdays');
    expect(changed).not.toHaveProperty('day');
    expect(changed).not.toHaveProperty('hidesText');
  });
});
