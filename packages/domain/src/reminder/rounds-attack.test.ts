// 回の計算を、作った決まりと不規則な実行で壊しにいく (docs/stage-8.md の「いつ送るか」)
import { describe, expect, it } from 'vitest';
import {
  advanceSignal,
  AGAIN_AFTER,
  completeSignal,
  firstSignalAt,
  latestRound,
  nextRound,
  readSignalSchedule,
  type SignalProgress,
  type SignalSchedule,
} from './index.ts';

const MINUTE = 60_000;
const QUARTER = 15 * MINUTE;
const DAY = 24 * 60 * MINUTE;
const JST = 9 * 60 * MINUTE;
const at = (text: string) => Date.parse(`${text.replace(' ', 'T')}:00+09:00`);

/** 種の決まった乱数。失敗を、同じ形で繰り返せる */
function randomOf(seed: number) {
  let state = seed;
  const next = (): number => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  return {
    int: (below: number) => Math.floor(next() * below),
    pick: <T>(values: readonly T[]) => values[Math.floor(next() * values.length)] as T,
  };
}
type Random = ReturnType<typeof randomOf>;

/** 月末・うるう年・年またぎを含む始まり */
const STARTS = [
  '2026-12-20 00:00',
  '2027-01-27 23:30',
  '2027-02-25 08:45',
  '2028-02-27 00:00',
  '2027-04-28 09:00',
  '2099-12-29 23:45',
];

function scheduleOf(random: Random, start: number): SignalSchedule {
  const time = `${random.pick(['00', '08', '09', '22', '23'])}:${random.pick(['00', '15', '30', '45'])}`;
  const day = new Date(start + JST + random.int(10) * DAY).toISOString().slice(0, 10);
  const repeat = random.pick(['once', 'daily', 'weekly', 'monthly']);
  const schedule = readSignalSchedule({
    ...{ repeat, time, date: day, again: random.int(4), to: 'all' },
    weekdays: [random.int(7), random.int(7)],
    day: random.pick([1, 28, 29, 30, 31]),
    // 回と同じ時刻から始まるものも作る
    from: random.pick([0, start, Date.parse(`${day}T${time}:00+09:00`)]),
  });
  if (!schedule) throw new Error('読めない');
  return schedule;
}

/** 別のやり方で数えた回。日を 1 つずつ見る */
function roundsOf(schedule: SignalSchedule, since: number, until: number): number[] {
  const rounds: number[] = [];
  for (let day = since - 40 * DAY; day <= until + 40 * DAY; day += DAY) {
    const date = new Date(day + JST);
    const text = date.toISOString().slice(0, 10);
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    const matches =
      schedule.repeat === 'daily' ||
      (schedule.repeat === 'once' && text === schedule.date) ||
      (schedule.repeat === 'weekly' && schedule.weekdays.includes(date.getUTCDay())) ||
      (schedule.repeat === 'monthly' && date.getUTCDate() === Math.min(schedule.day, last));
    const round = Date.parse(`${text}T${schedule.time}:00+09:00`);
    if (matches && round >= schedule.from) rounds.push(round);
  }
  return rounds;
}

const nextTick = (time: number) => Math.ceil((time - MINUTE) / QUARTER) * QUARTER + MINUTE;

const fresh = (schedule: SignalSchedule, now: number): SignalProgress => ({
  doneThrough: null,
  roundAt: null,
  sent: 0,
  nextAt: firstSignalAt(schedule, now),
});

describe('次の回と、いちばん新しい回', () => {
  it('日を 1 つずつ数えたものと同じになる', () => {
    const random = randomOf(7);
    for (let index = 0; index < 1500; index += 1) {
      const start = at(random.pick(STARTS));
      const schedule = scheduleOf(random, start);
      const rounds = roundsOf(schedule, start, start + 140 * DAY);
      // ちょうど回の時刻と、その前後も見る
      const point = rounds.some((round) => round >= start && round <= start + 70 * DAY)
        ? random.pick(
            rounds.filter((round) => round >= start && round <= start + 70 * DAY).slice(0, 8),
          ) + random.pick([-1, 0, 1, DAY, -DAY])
        : start;
      const shown = [schedule, point] as const;
      expect([...shown, nextRound(schedule, point)]).toEqual([
        ...shown,
        rounds.find((round) => round > point),
      ]);
      expect([...shown, latestRound(schedule, point)]).toEqual([
        ...shown,
        rounds.findLast((round) => round <= point),
      ]);
    }
  });
});

describe('15 分ごとに動かす', () => {
  it('どの回も、はじめと知らせ直しを、ちょうど 1 度ずつ送る', () => {
    const random = randomOf(11);
    for (let index = 0; index < 600; index += 1) {
      const start = at(random.pick(STARTS)) + MINUTE;
      const schedule = scheduleOf(random, start);
      const until = start + 75 * DAY;
      let progress = fresh(schedule, start);
      const sent: number[] = [];
      while (progress.nextAt !== null) {
        const now = Math.max(start, nextTick(progress.nextAt));
        if (now > until) break;
        const { sends, ...next } = advanceSignal(schedule, progress, now);
        progress = { ...progress, ...next };
        if (sends) sent.push((next.roundAt ?? 0) + (next.sent - 1) * AGAIN_AFTER);
        if (sent.length > 1000) throw new Error('止まらない');
      }
      const expected = roundsOf(schedule, start, until)
        .flatMap((round) =>
          Array.from({ length: schedule.again + 1 }, (_, slot) => round + slot * AGAIN_AFTER),
        )
        .filter((slot) => slot > start - AGAIN_AFTER && nextTick(slot) <= until);
      expect([schedule, start, sent]).toEqual([schedule, start, expected]);
    }
  });

  it('止まったり、二重に呼ばれたり、途中で相手や回数を変えたり「やった」を押しても、重ならない', () => {
    const random = randomOf(23);
    for (let index = 0; index < 600; index += 1) {
      const start = at(random.pick(STARTS)) + MINUTE;
      let schedule = scheduleOf(random, start);
      let progress = fresh(schedule, start);
      const sent = new Set<string>();
      let now = start;
      for (let step = 0; step < 400; step += 1) {
        // 同じ時刻、次の回、数時間の停止、数日の停止
        now += random.pick([0, QUARTER, QUARTER, QUARTER, 4 * QUARTER, 5 * 60 * MINUTE, 3 * DAY]);
        const move = random.int(20);
        if (move === 0) {
          // サーバーが書き直すときと同じに、`from` が同じなら進み具合を残す
          schedule = { ...schedule, again: random.int(4) };
          progress = { ...progress, nextAt: firstSignalAt(schedule, now) };
        }
        if (move === 1) {
          const done = completeSignal(schedule, progress, now);
          if (done && done.doneThrough > (progress.doneThrough ?? -1)) {
            progress = { ...progress, ...done };
          }
        }
        if (progress.nextAt === null || progress.nextAt > now) continue;
        const { sends, ...next } = advanceSignal(schedule, progress, now);
        progress = { ...progress, ...next };
        // 進めたら、次はいまより後
        expect(progress.nextAt === null || progress.nextAt > now).toBe(true);
        if (!sends) continue;
        const round = next.roundAt ?? 0;
        const slot = round + (next.sent - 1) * AGAIN_AFTER;
        expect(now - slot).toBeGreaterThanOrEqual(0);
        expect(now - slot).toBeLessThanOrEqual(AGAIN_AFTER);
        expect(next.sent).toBeLessThanOrEqual(4);
        expect(round).toBeGreaterThan(progress.doneThrough ?? -1);
        const key = `${String(round)}:${String(next.sent)}`;
        expect([schedule, key, sent.has(key)]).toEqual([schedule, key, false]);
        sent.add(key);
      }
    }
  });
});
