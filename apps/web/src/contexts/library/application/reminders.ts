import { dateInJapan, type Schedule } from '@torisetsu/domain/library';
import { readSignalSchedule, type SignalSchedule } from '@torisetsu/domain/reminder';
import { comingRound, dueRound, isFinished, signalKey } from '../../reminder/index.ts';
import { isTodo } from './lists.ts';
import { isInUse, type ProductEntry } from './state.ts';

/** 保管庫と記録ごとの、どの回まで済んだか */
export type DoneRounds = Readonly<Record<string, number>>;

export const keyOf = ({ vaultId, id }: Pick<ProductEntry, 'vaultId' | 'id'>): string =>
  signalKey(vaultId, id);

/** 「きょうのリマインダー」の 1 行 */
export interface TodayRow {
  readonly entry: ProductEntry;
  /** 「やった」を押すと済む回 */
  readonly round: number;
}

/** この版が知らない決まりなら undefined */
export const signalOf = (entry: Pick<ProductEntry, 'product'>): SignalSchedule | undefined => {
  const schedule: Schedule | undefined = isTodo(entry) ? entry.product.schedule : undefined;
  return schedule && readSignalSchedule(schedule);
};

export const isTo = ({ to }: Pick<SignalSchedule, 'to'>, accountId: string): boolean =>
  to === 'all' || to.includes(accountId);

/** 済んでいない回か、なければ、今日のこれからの回 */
export function doableRound(
  entry: ProductEntry,
  done: DoneRounds,
  now: number,
): number | undefined {
  const signal = signalOf(entry);
  if (!signal) return undefined;
  const through = done[keyOf(entry)] ?? null;
  const due = dueRound(signal, through, now);
  if (due !== undefined) return due;
  const coming = comingRound(signal, through, now);
  return coming !== undefined && dateInJapan(coming) === dateInJapan(now) ? coming : undefined;
}

/** 自分あての、済んでいない回と、今日のこれからの回。時刻の順 */
export const listToday = (
  entries: readonly ProductEntry[],
  accountId: string,
  done: DoneRounds,
  now: number,
): TodayRow[] =>
  entries
    .filter((entry) => {
      const signal = isInUse(entry) ? signalOf(entry) : undefined;
      return signal !== undefined && isTo(signal, accountId);
    })
    .flatMap((entry) => {
      const round = doableRound(entry, done, now);
      return round === undefined ? [] : [{ entry, round }];
    })
    .sort((a, b) => a.round - b.round || a.entry.product.editedAt - b.entry.product.editedAt);

/** 続けて 2 度押したとみなす間隔 */
const DOUBLE_PRESS = 1000;

/**
 * 「やった」を押すと、同じ所に、次の回やほかの行のボタンがすぐに来る。2 度押したときに、そちらまで済みにしない
 * @returns 受けてよければ true
 */
export function createPressGuard(): (at: number) => boolean {
  let last = -Infinity;
  return (at) => {
    const isDouble = at - last < DOUBLE_PRESS;
    last = at;
    return !isDouble;
  };
}

/** 済んだ、1 回だけのもの */
export function isOver(entry: ProductEntry, done: DoneRounds, now: number): boolean {
  const signal = signalOf(entry);
  return signal !== undefined && isFinished(signal, done[keyOf(entry)] ?? null, now);
}
