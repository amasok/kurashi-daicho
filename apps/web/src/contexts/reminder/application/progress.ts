import {
  AGAIN_AFTER,
  FINISHED_SIGNAL_DAYS,
  latestRound,
  nextRound,
  type SignalSchedule,
} from '@torisetsu/domain/reminder';

const DAY = 24 * 60 * 60_000;

/** 保管庫が違えば、同じ ID の記録でも、別のものとして扱う */
export const signalKey = (vaultId: string, recordId: string): string => `${vaultId} ${recordId}`;
/** `signalKey` の、保管庫の ID */
export const vaultOfKey = (key: string): string => key.split(' ')[0] ?? '';

/** 時刻が来て、まだ済んでいない回。30 日より前のものは、済んだとみなす */
export function dueRound(
  schedule: SignalSchedule,
  doneThrough: number | null,
  now: number,
): number | undefined {
  const round = latestRound(schedule, now);
  if (round === undefined || round < now - FINISHED_SIGNAL_DAYS * DAY) return undefined;
  return doneThrough !== null && round <= doneThrough ? undefined : round;
}

/** まだ来ていない、済んでいない回 */
export const comingRound = (
  schedule: SignalSchedule,
  doneThrough: number | null,
  now: number,
): number | undefined => nextRound(schedule, Math.max(now, doneThrough ?? 0));

/** もう知らせることがなく、残っている回もない。1 回だけのものだけが、こうなる */
export const isFinished = (
  schedule: SignalSchedule,
  doneThrough: number | null,
  now: number,
): boolean =>
  dueRound(schedule, doneThrough, now) === undefined &&
  comingRound(schedule, doneThrough, now) === undefined;

/** 次に知らせる日時。知らせ直しも入る。もうなければ undefined */
export function nextNoticeAt(
  schedule: SignalSchedule,
  doneThrough: number | null,
  now: number,
): number | undefined {
  const coming = comingRound(schedule, doneThrough, now);
  const due = dueRound(schedule, doneThrough, now);
  if (due === undefined) return coming;
  const again = Math.floor((now - due) / AGAIN_AFTER) + 1;
  // 知らせ直す前に次の回が来たら、次の回だけを知らせる
  return again <= schedule.again ? Math.min(due + again * AGAIN_AFTER, coming ?? Infinity) : coming;
}
