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
 * 「やった」を押すと、同じ所に、次の回やほかの行のボタンがすぐに来る。2 度押したときに、そちらまで済みにしない。
 * 時刻はどれも `timeStamp` と同じ数え方。`key` は記録ごとに違うもの
 */
export function createPressGuard() {
  let last = -Infinity;
  let accepted: string | null = null;
  const isSoon = (at: number) => at - last < DOUBLE_PRESS;
  const accept = (key: string, at: number) => {
    accepted = key;
    last = at;
    return true;
  };
  return {
    /** @returns 受けてよければ true */
    press: (key: string, at: number): boolean => {
      if (!isSoon(at)) return accept(key, at);
      last = at;
      return false;
    },
    /** 払いは行を狙ってするので、断るのは、同じ記録を続けたときだけ */
    swipe: (key: string, at: number): boolean =>
      !(isSoon(at) && key === accepted) && accept(key, at),
    /** 済んだ行が外れて、下の行が上がってきた。間隔を、ここから数え直す */
    shift: (at: number): void => {
      last = at;
    },
  };
}

/** 済んだ、1 回だけのもの */
export function isOver(entry: ProductEntry, done: DoneRounds, now: number): boolean {
  const signal = signalOf(entry);
  return signal !== undefined && isFinished(signal, done[keyOf(entry)] ?? null, now);
}
