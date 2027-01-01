import {
  addDays,
  addMonths,
  type CalendarDate,
  dateInJapan,
  lastDayOfPeriod,
  parseCalendarDate,
  type Schedule,
} from '../library/index.ts';

// リマインダーの「回」の計算 (docs/stage-8.md)。画面とサーバーで、同じものを使う。
// 時刻は日本のもので、日時はミリ秒で表す

const HOUR = 60 * 60_000;
const JAPAN_OFFSET = 9 * HOUR;

/** 知らせ直す間隔。これより遅れたものは、もう送らない */
export const AGAIN_AFTER = HOUR;
/** 知らせ直す回数の上限 */
export const MAX_AGAIN = 3;
/** 相手に選べる人の数。抜けた人が残っていてもよいように、保管庫の人数より多くする */
export const MAX_SIGNAL_PEOPLE = 20;
/** 1 つの保管庫の、合図の数 */
export const MAX_SIGNALS = 100;
/** 済んだ 1 回だけのものの合図を、残す日数 */
export const FINISHED_SIGNAL_DAYS = 30;

const TIME = /^(?:[01][0-9]|2[0-3]):(?:00|15|30|45)$/;
/** 選べる時刻か。15 分刻み */
export const isSignalTime = (text: string): boolean => TIME.test(text);

/** 日付が 4 桁の年に収まる範囲 */
const LAST_FROM = Date.UTC(2900, 0, 1);

/** 合図の決まり。記録の `schedule` のうち、サーバーに渡すもの。文を出すかどうかは入れない */
export type SignalSchedule = {
  /** 日本の時刻。15 分刻み */
  readonly time: string;
  /** これより前の回は、ないものとする */
  readonly from: number;
  readonly again: number;
  /** 知らせる相手の、アカウントの ID。`all` は、保管庫の全員 */
  readonly to: 'all' | readonly string[];
} & (
  | { readonly repeat: 'once'; readonly date: CalendarDate }
  | { readonly repeat: 'daily' }
  /** 0 が日曜 */
  | { readonly repeat: 'weekly'; readonly weekdays: readonly number[] }
  /** その日のない月では、月の終わりの日 */
  | { readonly repeat: 'monthly'; readonly day: number }
);

/** 記録の `schedule` か、要求で届いたもの。値は、まだ確かめていない */
type ScheduleFields = {
  readonly [Name in keyof Omit<Schedule, 'hidesText' | 'date'>]?: Schedule[Name] | undefined;
} & { readonly date?: string | undefined };

/**
 * 決まりとして使える形に、そろえて読む。同じ決まりなら、JSON にしても同じ文字列になる。
 * この版が知らない繰り返しや、範囲の外の値なら undefined
 */
export function readSignalSchedule(schedule: ScheduleFields): SignalSchedule | undefined {
  const { repeat, time, date, weekdays, day, from, again, to } = schedule;
  if (time === undefined || !TIME.test(time)) return undefined;
  if (!isWithin(from, 0, LAST_FROM) || !isWithin(again, 0, MAX_AGAIN)) return undefined;
  const people = to === 'all' ? ('all' as const) : readPeople(to);
  if (!people) return undefined;
  const common = { time, from, again, to: people };
  switch (repeat) {
    case 'once': {
      const on = date === undefined ? undefined : parseCalendarDate(date);
      return on && { repeat, ...common, date: on };
    }
    case 'daily':
      return { repeat, ...common };
    case 'weekly': {
      const days = [...new Set(weekdays)].sort((a, b) => a - b);
      if (days.length === 0 || !days.every((each) => isWithin(each, 0, 6))) return undefined;
      return { repeat, ...common, weekdays: days };
    }
    case 'monthly':
      return isWithin(day, 1, 31) ? { repeat, ...common, day } : undefined;
    default:
      return undefined;
  }
}

function readPeople(to: Schedule['to'] | undefined): readonly string[] | undefined {
  if (to === undefined || typeof to === 'string') return undefined;
  const people = [...new Set(to)].sort();
  return people.length > 0 && people.length <= MAX_SIGNAL_PEOPLE ? people : undefined;
}

const isWithin = (value: number | undefined, min: number, max: number): value is number =>
  value !== undefined && Number.isInteger(value) && value >= min && value <= max;

const roundOn = (date: CalendarDate, time: string): number =>
  Date.parse(`${date}T${time}:00+09:00`);

/** 回の日時を、日本の日時の文にする。`2026-12-28T07:15` の形 */
export const roundText = (round: number): string =>
  `${dateInJapan(round)}T${new Date(round + JAPAN_OFFSET).toISOString().slice(11, 16)}`;

/** `roundText` の逆。暦にない日と、選べない時刻なら undefined */
export function readRound(text: string): number | undefined {
  const [day = '', time = '', ...rest] = text.split('T');
  const date = parseCalendarDate(day);
  return date && isSignalTime(time) && rest.length === 0 ? roundOn(date, time) : undefined;
}

/** `after` より後の、はじめの回。もうなければ undefined */
export function nextRound(schedule: SignalSchedule, after: number): number | undefined {
  const start = Math.max(after, schedule.from - 1);
  return roundsAround(schedule, start, 1).find((round) => round > start);
}

/** `until` までの、いちばん新しい回。まだなければ undefined */
export function latestRound(schedule: SignalSchedule, until: number): number | undefined {
  const round = roundsAround(schedule, until, -1).find((each) => each <= until);
  return round !== undefined && round >= schedule.from ? round : undefined;
}

/** その日時の日から、先か前へ順に、次の 1 回が必ず入るところまでの回 */
function roundsAround(schedule: SignalSchedule, at: number, step: 1 | -1): number[] {
  const { time } = schedule;
  const today = dateInJapan(at);
  switch (schedule.repeat) {
    case 'once':
      return [roundOn(schedule.date, time)];
    case 'daily':
      return [0, 1].map((days) => roundOn(addDays(today, days * step), time));
    case 'weekly':
      return [0, 1, 2, 3, 4, 5, 6, 7]
        .map((days) => addDays(today, days * step))
        .filter((date) => schedule.weekdays.includes(new Date(date).getUTCDay()))
        .map((date) => roundOn(date, time));
    case 'monthly':
      return [0, 1].map((months) => {
        const first = addMonths(`${today.slice(0, 7)}-01` as CalendarDate, months * step);
        const last = lastDayOfPeriod(first, 1);
        const date = addDays(first, schedule.day - 1);
        return roundOn(date < last ? date : last, time);
      });
  }
}

/** 知らせる 1 度。1 つの回につき、はじめと、知らせ直しの分がある */
interface Slot {
  readonly round: number;
  /** 0 がはじめ */
  readonly index: number;
  readonly at: number;
}

const slotOf = (round: number, index: number): Slot => ({
  round,
  index,
  at: round + index * AGAIN_AFTER,
});

/** いまより前の、いちばん新しい 1 度 */
function latestSlot(schedule: SignalSchedule, now: number): Slot | undefined {
  const round = latestRound(schedule, now);
  if (round === undefined) return undefined;
  return slotOf(round, Math.min(schedule.again, Math.floor((now - round) / AGAIN_AFTER)));
}

const timeAfter = (schedule: SignalSchedule, { round, index }: Slot): number | null =>
  index < schedule.again ? slotOf(round, index + 1).at : (nextRound(schedule, round) ?? null);

/** 決まりを置いたときの、次に知らせる日時。少し遅れて届いた決まりの分も、まだ送れるなら入れる */
export function firstSignalAt(schedule: SignalSchedule, now: number): number | null {
  const latest = latestSlot(schedule, now);
  if (!latest) return nextRound(schedule, now) ?? null;
  return now - latest.at <= AGAIN_AFTER ? latest.at : timeAfter(schedule, latest);
}

/** 合図の進み具合 */
export interface SignalProgress {
  /** どの回まで済んだか */
  readonly doneThrough: number | null;
  /** 最後に知らせた回と、その回の何度目まで進んだか。遅れて送らなかった分も数える */
  readonly roundAt: number | null;
  readonly sent: number;
  /** 次に知らせる日時。もうなければ null */
  readonly nextAt: number | null;
}

/** 時刻の来た合図を、いまより先へ進める。`sends` は、いま知らせるか */
export function advanceSignal(
  schedule: SignalSchedule,
  { doneThrough, roundAt, sent }: SignalProgress,
  now: number,
): Omit<SignalProgress, 'doneThrough' | 'nextAt'> & {
  readonly nextAt: number | null;
  readonly sends: boolean;
} {
  const slot = latestSlot(schedule, now);
  const stay = { roundAt, sent, sends: false };
  if (!slot) return { ...stay, nextAt: nextRound(schedule, now) ?? null };
  if (doneThrough !== null && slot.round <= doneThrough) {
    return { ...stay, nextAt: nextRound(schedule, Math.max(now, doneThrough)) ?? null };
  }
  const nextAt = timeAfter(schedule, slot);
  // 相手だけを変えたときなどに、送った分をもう 1 度は送らない
  const isSent = roundAt === slot.round && slot.index < sent;
  return isSent || now - slot.at > AGAIN_AFTER
    ? { ...stay, nextAt }
    : { roundAt: slot.round, sent: slot.index + 1, nextAt, sends: true };
}

/**
 * 「やった」を押した後の、済んだ回と、次に知らせる日時。まだ済んでいない回の分は動かさない。
 * その日時までに回がなければ undefined
 */
export function completeSignal(
  schedule: SignalSchedule,
  { nextAt }: Pick<SignalProgress, 'nextAt'>,
  through: number,
): (Pick<SignalProgress, 'nextAt'> & { readonly doneThrough: number }) | undefined {
  const doneThrough = latestRound(schedule, through);
  if (doneThrough === undefined) return undefined;
  const pending = nextAt === null ? undefined : latestRound(schedule, nextAt);
  if (pending === undefined || pending > doneThrough) return { doneThrough, nextAt };
  return { doneThrough, nextAt: nextRound(schedule, doneThrough) ?? null };
}

/** 「やった」を押せるのは、日本の今日の回まで */
export const isDoable = (through: number, now: number): boolean =>
  through < roundOn(addDays(dateInJapan(now), 1), '00:00');

/**
 * 前の予定に戻す。済んだかどうかは、いまの予定でしか持っていないので、過ぎた回はないものにする。2 台で戻しても
 * 同じ値になるように、いまの時刻ではなく、いちばん新しい回の直後からにする
 * @returns 読めなければ `invalid`、これから知らせる回がなければ `past`
 */
export function restoredSchedule(before: Schedule, now: number): Schedule | 'invalid' | 'past' {
  const signal = readSignalSchedule(before);
  if (!signal) return 'invalid';
  if (nextRound(signal, now) === undefined) return 'past';
  const latest = latestRound({ ...signal, from: 0 }, now);
  return latest === undefined ? before : { ...before, from: Math.max(before.from, latest + 1) };
}
