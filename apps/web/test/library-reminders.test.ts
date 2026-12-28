// 「きょうのリマインダー」の並びと、いつ知らせるかの入力。中身は架空のもの
import type { Product, Schedule } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  createPressGuard,
  doableRound,
  isOver,
  keyOf,
  listToday,
} from '../src/contexts/library/application/reminders.ts';
import {
  firstSchedule,
  isPast,
  isToNobody,
  keepsTiming,
  scheduleInput,
  toSchedule,
} from '../src/contexts/library/application/schedule-input.ts';
import { firstMistake, toInput } from '../src/contexts/library/application/product-input.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';
import { againText, roundText, scheduleText } from '../src/contexts/library/ui/messages.ts';

const at = (text: string): number => Date.parse(`${text}:00+09:00`);
/** 月曜日 */
const NOW = at('2026-12-28T12:00');

const daily = {
  ...{ repeat: 'daily', time: '07:15', again: 1, to: ['hanako'] },
  from: at('2026-12-01T00:00'),
} as unknown as Schedule;

function entry(id: string, schedule: Partial<Schedule> = {}, more: object = {}): ProductEntry {
  return {
    ...{ id, vaultId: 'v', version: 1, generation: 1, locked: null, deletedAt: null },
    ...{ createdBy: 'hanako', expired: [], waiting: null, unsentFiles: [] },
    product: { kind: 'todo', name: id, editedAt: 1, schedule: { ...daily, ...schedule }, ...more },
  } as unknown as ProductEntry;
}
const idsOf = (entries: ProductEntry[], done = {}) =>
  listToday(entries, 'hanako', done, NOW).map((row) => row.entry.id);

describe('きょうのリマインダー', () => {
  it('自分あての、まだの回と今日のこれからの回だけを、時刻の順に出す', () => {
    expect(
      idsOf([
        entry('夜', { time: '21:00', from: at('2026-12-28T00:00') }),
        entry('朝'),
        entry('全員', { time: '08:00', to: 'all' }),
        entry('ほかの人', { to: ['taro'] }),
        entry('明日', { repeat: 'once', date: '2026-12-29' } as Partial<Schedule>),
        entry('製品', {}, { kind: 'product' }),
      ]),
    ).toEqual(['朝', '全員', '夜']);
  });

  it('前の日の回がまだなら、それを先に出す', () => {
    const night = entry('夜', { time: '21:00' });
    expect(doableRound(night, {}, NOW)).toBe(at('2026-12-27T21:00'));
  });

  it('済ませたものは消え、次の日の回は出さない', () => {
    const one = entry('朝');
    const round = doableRound(one, {}, NOW);
    expect(round).toBe(at('2026-12-28T07:15'));
    expect(idsOf([one], { [keyOf(one)]: round })).toEqual([]);
    const tomorrow = at('2026-12-29T07:15');
    expect(doableRound(one, { [keyOf(one)]: round ?? 0 }, tomorrow)).toBe(tomorrow);
  });

  it('続けて 2 度押しても、次の回や下の行までは済みにしない', () => {
    const { press } = createPressGuard();
    expect([0, 300, 1300].map((time) => press('a', time))).toEqual([true, false, true]);
  });

  it('済んだ行が遅れて外れても、上がってきた行のボタンまでは押させない', () => {
    const { press, shift } = createPressGuard();
    expect(press('a', 0)).toBe(true);
    shift(620);
    expect(press('b', 1100)).toBe(false);
    expect(press('b', 2100)).toBe(true);
  });

  it('続けて払っても、ほかの記録なら受ける。同じ記録の次の回は受けない', () => {
    const { press, swipe } = createPressGuard();
    expect(swipe('a', 0)).toBe(true);
    expect(swipe('a', 300)).toBe(false);
    expect(swipe('b', 500)).toBe(true);
    expect(press('c', 900)).toBe(false);
    expect(swipe('c', 1000)).toBe(true);
    expect(swipe('c', 2000)).toBe(true);
  });

  it('この版が知らない繰り返しなら、出さない', () => {
    expect(idsOf([entry('読めない', { repeat: 'yearly' })])).toEqual([]);
  });

  it('1 回だけのものは、済ませたら終わり。繰り返すものは終わらない', () => {
    const once = entry('1 回', { repeat: 'once', date: '2026-12-28' } as Partial<Schedule>);
    const round = at('2026-12-28T07:15');
    expect(isOver(once, {}, NOW)).toBe(false);
    expect(isOver(once, { [keyOf(once)]: round }, NOW)).toBe(true);
    expect(isOver(entry('毎日'), { v: round }, NOW)).toBe(false);
  });
});

describe('いつ知らせるかの入力', () => {
  it('初めは、次の正時に自分へ。日をまたいでも、日本の日付にする', () => {
    expect(firstSchedule('hanako', at('2026-12-28T12:20'))).toMatchObject({
      ...{ repeat: 'once', date: '2026-12-28', time: '13:00', weekdays: [1], day: 28 },
      ...{ again: 1, to: ['hanako'], showsText: true },
    });
    expect(firstSchedule('hanako', at('2026-12-31T23:30'))).toMatchObject({
      ...{ date: '2027-01-01', time: '00:00', weekdays: [5], day: 1 },
    });
  });

  it('1 回だけのものは、過ぎた日時を断る', () => {
    const first = firstSchedule('hanako', NOW);
    expect(isPast(first, NOW)).toBe(false);
    expect(isPast({ ...first, time: '11:45' }, NOW)).toBe(true);
    expect(isPast({ ...first, repeat: 'daily', time: '11:45' }, NOW)).toBe(false);
  });

  it('相手や回数だけを変えたら、始まりも、知らない項目も変えない', () => {
    const before = { ...daily, later: 'x' } as Schedule;
    const input = { ...scheduleInput(before), again: 3, to: 'all' as const, showsText: false };
    expect(keepsTiming(input, before)).toBe(true);
    expect(toSchedule(input, before, NOW)).toEqual({
      ...{ ...before, again: 3, to: 'all', hidesText: true },
    });
  });

  it.each([{ repeat: 'yearly', date: '2027-01-01' }, { to: 'owners' }])(
    'この版が知らない決まりは、メモを直しても変えない %o',
    (part) => {
      const schedule = { ...daily, ...part } as unknown as Schedule;
      const { product } = entry('後の版', schedule);
      const start = product as Product;
      const input = { ...toInput(start), note: 'メモ' };
      expect(firstMistake(input, start)).toBeNull();
      expect(toSchedule(input.schedule, schedule, NOW)).toBe(schedule);
    },
  );

  it('相手がもうだれもいなければ、選び直してもらう', () => {
    const people = [{ accountId: 'hanako' }];
    expect(isToNobody({ to: ['taro'] }, people)).toBe(true);
    expect(isToNobody({ to: ['taro', 'hanako'] }, people)).toBe(false);
    expect(isToNobody({ to: 'all' }, people)).toBe(false);
    expect(isToNobody({ to: ['taro'] }, [])).toBe(false);
  });

  it('繰り返しを変えたら、前の繰り返しの項目を残さず、いまから始める', () => {
    const before = { ...daily, repeat: 'weekly', weekdays: [1, 4] } as Schedule;
    expect(keepsTiming({ ...scheduleInput(before), weekdays: [4, 1] }, before)).toBe(true);
    const monthly = toSchedule({ ...scheduleInput(before), repeat: 'monthly' }, before, NOW);
    expect(monthly).toMatchObject({ repeat: 'monthly', day: 1, from: NOW });
    expect(monthly).not.toHaveProperty('weekdays');
  });
});

it('いつ・何回を、短い文にする', () => {
  const text = (part: object) => scheduleText({ ...daily, ...part });
  expect(text({})).toBe('毎日 7:15');
  expect(text({ repeat: 'weekly', weekdays: [4, 1] })).toBe('毎週 月・木 7:15');
  expect(text({ repeat: 'monthly', day: 31 })).toBe('毎月 31 日 7:15');
  expect(text({ repeat: 'yearly' })).toBe('7:15');
  expect([againText(0), againText(2)]).toEqual(['しない', '1 時間おきに 2 回']);
  expect(roundText(at('2026-12-28T07:15'), NOW)).toBe('今日 7:15');
  expect(roundText(at('2026-12-29T00:00'), NOW)).toBe('明日 0:00');
  expect(roundText(at('2027-01-02T07:15'), NOW)).toBe('2027年1月2日（土）7:15');
});
