import { dateInJapan, parseCalendarDate, type Schedule } from '@torisetsu/domain/library';
import { MAX_SIGNAL_PEOPLE, nextRound, readSignalSchedule } from '@torisetsu/domain/reminder';

const HOUR = 60 * 60_000;
const JAPAN_OFFSET = 9 * HOUR;

export const REPEATS = ['once', 'daily', 'weekly', 'monthly'] as const;
export type Repeat = (typeof REPEATS)[number];

/** リマインダーの、いつ・だれに・何回の入力。時刻と日付は、入れていなければ空 */
export interface ScheduleInput {
  readonly repeat: Repeat;
  /** `07:15` の形 */
  readonly time: string;
  readonly date: string;
  readonly weekdays: readonly number[];
  /** 毎月の日 */
  readonly day: number;
  /** 知らせ直す回数 */
  readonly again: number;
  /** `all` か、アカウントの ID の並び。初めは自分なので、画面が入れる */
  readonly to: 'all' | readonly string[];
  readonly showsText: boolean;
}

export type ScheduleMistake = 'time' | 'date' | 'weekdays' | 'to';

const isRepeat = (repeat: string | undefined): repeat is Repeat =>
  REPEATS.some((each) => each === repeat);

export const scheduleInput = (schedule: Schedule | undefined): ScheduleInput => ({
  repeat: isRepeat(schedule?.repeat) ? schedule.repeat : 'once',
  time: schedule?.time ?? '',
  date: schedule?.date ?? '',
  weekdays: schedule?.weekdays ?? [],
  day: schedule?.day ?? 1,
  again: schedule?.again ?? 1,
  to: typeof schedule?.to === 'string' ? 'all' : (schedule?.to ?? []),
  showsText: schedule?.hidesText !== true,
});

/** この版が知らない決まり。読み違えたまま書き直さないように、前のものを残す */
export const isUnknown = (schedule: Schedule | undefined): boolean =>
  schedule !== undefined && !readSignalSchedule(schedule);

/** 相手が、もうだれも保管庫にいない。人がまだ分からなければ、いるものとする */
export const isToNobody = (
  { to }: Pick<ScheduleInput, 'to'>,
  people: readonly { readonly accountId: string }[],
): boolean =>
  to !== 'all' && people.length > 0 && !people.some(({ accountId }) => to.includes(accountId));

export function scheduleMistake(input: ScheduleInput): ScheduleMistake | null {
  if (input.repeat === 'once' && !parseCalendarDate(input.date)) return 'date';
  if (input.repeat === 'weekly' && input.weekdays.length === 0) return 'weekdays';
  if (input.time === '') return 'time';
  if (input.to !== 'all' && (input.to.length === 0 || input.to.length > MAX_SIGNAL_PEOPLE)) {
    return 'to';
  }
  return null;
}

/** 時刻と繰り返しだけ。だれに・何回は、変えても回は変わらない */
const timingOf = ({
  repeat,
  time,
  date,
  weekdays,
  day,
}: Pick<ScheduleInput, 'time' | 'weekdays' | 'day'> & {
  readonly repeat: string;
  readonly date?: string | undefined;
}) => ({
  ...{ repeat, time },
  ...(repeat === 'once' && { date }),
  ...(repeat === 'weekly' && { weekdays: [...weekdays].sort((a, b) => a - b) }),
  ...(repeat === 'monthly' && { day }),
});

/** 時刻も繰り返しも、前から変えていない */
export const keepsTiming = (input: ScheduleInput, before: Schedule | undefined): boolean =>
  before !== undefined &&
  JSON.stringify(timingOf(input)) ===
    JSON.stringify(timingOf({ ...before, weekdays: before.weekdays ?? [], day: before.day ?? 0 }));

/** これから知らせることが、1 度もない。1 回だけのものの日時が過ぎている */
export function isPast(input: ScheduleInput, now = Date.now()): boolean {
  const schedule = toSchedule(input, undefined, now);
  const signal = schedule && readSignalSchedule(schedule);
  return signal !== null && signal !== undefined && nextRound(signal, now) === undefined;
}

/** この画面で決める項目。知らない項目は、前のものを残す */
const ENTERED: readonly string[] = ['date', 'weekdays', 'day', 'hidesText'];

/**
 * 入力から、いつ・だれに・何回を作る。時刻か繰り返しを変えたときは、いまより前の回をないものにする
 * @returns 決まりに合わなければ null
 */
export function toSchedule(
  input: ScheduleInput,
  before: Schedule | undefined,
  now: number,
): Schedule | null {
  if (before && isUnknown(before)) return before;
  if (scheduleMistake(input) !== null) return null;
  const others = Object.entries(before ?? {}).filter(([name]) => !ENTERED.includes(name));
  const schedule = {
    ...Object.fromEntries(others),
    ...timingOf(input),
    from: before && keepsTiming(input, before) ? before.from : now,
    ...{ again: input.again, to: input.to },
    ...(!input.showsText && { hidesText: true }),
  } as object as Schedule;
  return readSignalSchedule(schedule) ? schedule : null;
}

/** 登録のはじめの値。次の正時に、自分に知らせる */
export function firstSchedule(accountId: string, now: number): ScheduleInput {
  const at = Math.floor(now / HOUR) * HOUR + HOUR;
  const hour = new Date(at + JAPAN_OFFSET).getUTCHours();
  return {
    ...scheduleInput(undefined),
    ...{ date: dateInJapan(at), time: `${String(hour).padStart(2, '0')}:00`, to: [accountId] },
    weekdays: [new Date(dateInJapan(at)).getUTCDay()],
    day: Number(dateInJapan(at).slice(8)),
  };
}
