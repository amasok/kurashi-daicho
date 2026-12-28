// リマインダーの回の計算 (docs/stage-8.md)。日時は、どれも日本のもの
import { describe, expect, it } from 'vitest';
import type { Schedule } from '../library/index.ts';
import {
  advanceSignal,
  completeSignal,
  firstSignalAt,
  isDoable,
  latestRound,
  nextRound,
  readRound,
  readSignalSchedule,
  roundText,
  type SignalProgress,
  type SignalSchedule,
} from './index.ts';

const HOUR = 60 * 60_000;
const at = (text: string) => Date.parse(`${text.replace(' ', 'T')}:00+09:00`);
const shown = (time: number | null | undefined) =>
  time === null || time === undefined
    ? time
    : new Date(time + 9 * HOUR).toISOString().slice(0, 16).replace('T', ' ');

const daily = { repeat: 'daily', time: '07:15', from: 0, again: 1, to: 'all' };
function read(fields: object): SignalSchedule {
  const schedule = readSignalSchedule({ ...daily, ...fields });
  if (!schedule) throw new Error('読めない');
  return schedule;
}

describe('決まりを読む', () => {
  it('同じ決まりなら、並びが違っても、余りがあっても、同じ文字列になる', () => {
    const [a, b] = [
      { repeat: 'weekly', time: '07:15', weekdays: [5, 1, 1], from: 1, again: 0, to: ['b', 'a'] },
      { to: ['a', 'b', 'a'], again: 0, from: 1, weekdays: [1, 5], time: '07:15', repeat: 'weekly' },
    ];
    const text = JSON.stringify(readSignalSchedule(a));
    expect(JSON.stringify(readSignalSchedule({ ...b, day: 3, hidesText: true } as Schedule))).toBe(
      text,
    );
    expect(text).not.toMatch(/hidesText|day"/);
  });

  it.each([
    { repeat: 'yearly' },
    { time: '7:15' },
    { time: '07:10' },
    { time: '24:00' },
    { from: -1 },
    { from: 1.5 },
    { from: 8.64e15 },
    { again: 4 },
    { again: -1 },
    { to: [] },
    { to: 'me' },
    { to: Array.from({ length: 21 }, (_, index) => String(index)) },
    { repeat: 'once' },
    { repeat: 'once', date: '2026-02-30' },
    { repeat: 'weekly' },
    { repeat: 'weekly', weekdays: [] },
    { repeat: 'weekly', weekdays: [7] },
    { repeat: 'monthly' },
    { repeat: 'monthly', day: 32 },
    { repeat: 'monthly', day: 0 },
  ])('%j は使わない', (fields) => {
    expect(readSignalSchedule({ ...daily, ...fields })).toBeUndefined();
  });
});

describe('回', () => {
  it.each([
    [{}, '2026-12-31 07:15', '2027-01-01 07:15'],
    [{}, '2026-12-31 07:14', '2026-12-31 07:15'],
    [{ time: '00:00' }, '2026-12-31 23:59', '2027-01-01 00:00'],
    // 2026-12-28 は月曜
    [{ repeat: 'weekly', weekdays: [1] }, '2026-12-28 07:15', '2027-01-04 07:15'],
    [{ repeat: 'weekly', weekdays: [0, 3] }, '2026-12-28 07:15', '2026-12-30 07:15'],
    [{ repeat: 'monthly', day: 31 }, '2027-01-31 07:15', '2027-02-28 07:15'],
    [{ repeat: 'monthly', day: 31 }, '2027-02-28 07:15', '2027-03-31 07:15'],
    [{ repeat: 'monthly', day: 30 }, '2028-01-30 07:15', '2028-02-29 07:15'],
    [{ repeat: 'monthly', day: 5 }, '2026-12-05 07:15', '2027-01-05 07:15'],
    [{ repeat: 'once', date: '2027-01-01' }, '2026-12-01 00:00', '2027-01-01 07:15'],
    [{ repeat: 'once', date: '2027-01-01' }, '2027-01-01 07:15', undefined],
    [{ from: at('2027-03-01 12:00') }, '2026-12-01 00:00', '2027-03-02 07:15'],
  ])('%j の、%s の次は %s', (fields, after, next) => {
    expect(shown(nextRound(read(fields), at(after)))).toBe(next);
  });

  it.each([
    [{}, '2027-01-01 07:14', '2026-12-31 07:15'],
    [{}, '2027-01-01 07:15', '2027-01-01 07:15'],
    [{ repeat: 'weekly', weekdays: [1] }, '2027-01-04 07:14', '2026-12-28 07:15'],
    [{ repeat: 'monthly', day: 31 }, '2027-03-30 23:00', '2027-02-28 07:15'],
    [{ repeat: 'monthly', day: 31 }, '2027-01-30 23:00', '2026-12-31 07:15'],
    [{ from: at('2027-01-01 08:00') }, '2027-01-01 12:00', undefined],
    [{ repeat: 'once', date: '2027-01-01' }, '2028-01-01 00:00', '2027-01-01 07:15'],
  ])('%j の、%s までのいちばん新しいものは %s', (fields, until, latest) => {
    expect(shown(latestRound(read(fields), at(until)))).toBe(latest);
  });

  it('どの決まりでも、次とその前が行き来する', () => {
    for (const fields of [
      {},
      { repeat: 'weekly', weekdays: [2, 6] },
      ...[1, 28, 29, 30, 31].map((day) => ({ repeat: 'monthly', day })),
    ]) {
      const schedule = read(fields);
      let round = at('2027-01-01 00:00');
      for (let index = 0; index < 60; index++) {
        const next = nextRound(schedule, round) ?? Number.NaN;
        expect(next).toBeGreaterThan(round);
        expect(latestRound(schedule, next)).toBe(next);
        expect(index === 0 || latestRound(schedule, next - 1) === round).toBe(true);
        round = next;
      }
    }
  });
});

describe('知らせる', () => {
  const none = { doneThrough: null, roundAt: null, sent: 0, nextAt: null };
  const round = at('2027-01-01 07:15');

  it('置いたときは、いまから先。少し遅れて届いた分は、まだ送る', () => {
    const first = (now: string, fields = {}) => shown(firstSignalAt(read(fields), at(now)));
    expect(first('2027-01-01 07:00')).toBe('2027-01-01 07:15');
    expect(first('2027-01-01 07:40')).toBe('2027-01-01 07:15');
    expect(first('2027-01-01 08:20')).toBe('2027-01-01 08:15');
    expect(first('2027-01-01 09:16')).toBe('2027-01-02 07:15');
    expect(first('2027-01-01 07:40', { from: at('2027-01-01 07:30') })).toBe('2027-01-02 07:15');
    expect(first('2027-01-02 00:00', { repeat: 'once', date: '2027-01-01' })).toBeNull();
  });

  it('1 時間おきに、決めた回数だけ知らせ直し、次の回へ進む', () => {
    let state: SignalProgress = { ...none, nextAt: round };
    const sent: (string | null | undefined)[] = [];
    for (let now = round + 60_000; now < round + 30 * HOUR; now += HOUR / 4) {
      if (state.nextAt === null || state.nextAt > now) continue;
      const { sends, ...next } = advanceSignal(read({ again: 2 }), state, now);
      if (sends) sent.push(shown(now));
      state = { ...state, ...next };
    }
    expect(sent).toEqual([
      ...['2027-01-01 07:16', '2027-01-01 08:16', '2027-01-01 09:16'],
      ...['2027-01-02 07:16', '2027-01-02 08:16', '2027-01-02 09:16'],
    ]);
  });

  it('1 時間より遅れたものは、送らずに進める。長く止まっていても、1 度で追い付く', () => {
    const late = advanceSignal(read({}), { ...none, nextAt: round }, at('2027-01-01 12:00'));
    expect([late.sends, shown(late.nextAt)]).toEqual([false, '2027-01-02 07:15']);
    const months = advanceSignal(read({}), { ...none, nextAt: round }, at('2027-06-01 08:16'));
    expect([months.sends, months.sent, shown(months.nextAt)]).toEqual([
      ...[true, 2, '2027-06-02 07:15'],
    ]);
  });

  it('済んだ回と、送った分は送らない', () => {
    const now = round + 60_000;
    const state = { ...none, nextAt: round };
    expect(advanceSignal(read({}), { ...state, doneThrough: round }, now)).toMatchObject({
      ...{ sends: false, nextAt: round + 24 * HOUR },
    });
    expect(advanceSignal(read({}), { ...state, roundAt: round, sent: 1 }, now)).toMatchObject({
      ...{ sends: false, nextAt: round + HOUR },
    });
  });

  it('1 回だけのものは、終わると次がない', () => {
    const once = read({ repeat: 'once', date: '2027-01-01', again: 0 });
    expect(advanceSignal(once, { ...none, nextAt: round }, round)).toEqual({
      ...{ roundAt: round, sent: 1, nextAt: null, sends: true },
    });
  });
});

describe('「やった」', () => {
  const round = at('2027-01-04 07:15');

  it('知らせ直しをやめ、次の回へ進める。ためた分も、1 度で済む', () => {
    expect(completeSignal(read({}), { nextAt: round + HOUR }, round + 5)).toEqual({
      ...{ doneThrough: round, nextAt: round + 24 * HOUR },
    });
  });

  it('遅れて届いた分で、まだ済んでいない回の知らせを動かさない', () => {
    const nextAt = round + HOUR;
    expect(completeSignal(read({}), { nextAt }, round - 24 * HOUR)).toEqual({
      ...{ doneThrough: round - 24 * HOUR, nextAt },
    });
  });

  it('決めた日時より前の回には、使わない', () => {
    expect(completeSignal(read({ from: round }), { nextAt: round }, round - 1)).toBeUndefined();
  });

  it('押せるのは、日本の今日の終わりまで', () => {
    const now = at('2027-01-01 08:00');
    expect(isDoable(at('2027-01-01 23:45'), now)).toBe(true);
    expect(isDoable(at('2027-01-02 00:00'), now)).toBe(false);
  });
});

describe('回の日時の文', () => {
  it('日本の日時にして、元に戻せる', () => {
    const round = at('2027-01-01 00:15');
    expect(roundText(round)).toBe('2027-01-01T00:15');
    expect(readRound('2027-01-01T00:15')).toBe(round);
  });

  it.each([
    ...['', '2027-01-01', '2027-02-29T07:15', '2027-01-01T07:10', '2027-01-01T24:00'],
    ...['2027-01-01T07:15:00', '2027-01-01T07:15Z', '2027-01-01T07:15T', '2027-01-01T07:15\n'],
  ])('%j は読まない', (text) => {
    expect(readRound(text)).toBeUndefined();
  });
});
