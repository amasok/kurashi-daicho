import { isHolding } from './asset.ts';
import { businessDayFrom, nextBusinessDay } from './business-day.ts';
import { addMonths, type CalendarDate } from './calendar-date.ts';
import { isMonth } from './dividend.ts';
import { isPrice } from './estimate.ts';
import { heldLot } from './holding.ts';
import { accepts, kindOf } from './kinds.ts';
import {
  type Asset,
  type Distribution,
  type Lot,
  MAX_LOTS,
  type NewerProduct,
  type PlanTerm,
  type Product,
  type RoundTerm,
  type RoundTrack,
} from './product.ts';

// 積立と、分配金の再投資の、月ごとの回 (docs/assets.md の「積立と再投資」)。いつの値段が要るかを、ここで決める。
// 記録するのは `round-record.ts`

type AnyProduct = Product | NewerProduct;

export type RoundKind = 'plan' | 'reinvest';

/** 1 つの持ち分の、1 か月分 */
export interface Round {
  readonly kind: RoundKind;
  readonly lotId: string;
  /** 「2027-01」。約定が次の月にずれても、設定日の月 */
  readonly month: string;
  /** 約定の日か、決算日。この日の値段で買う */
  readonly on: CalendarDate;
  /** 積立の額 (円) */
  readonly amount?: number;
  /** 日を替えた回数が多すぎるので、もう頼まない。人に日を決めてもらう */
  readonly isStopped: boolean;
}

/** 次の営業日を頼み直す回数。超えたら、人に日を決めてもらう */
export const MAX_TRIES = 10;
/** 1 つの持ち分の、積立と再投資のそれぞれで、1 度に調べる回の数。残りは、入れるたびに続く */
const MAX_DUE = 12;
/** 調べる持ち分の数。上限を超えた記録も読めるので、サーバーの計算が増えすぎないようにする */
const MAX_SEEN_LOTS = 2 * MAX_LOTS;

/** 積立と再投資ができる種類。口数の端数が決まっている、投資信託だけ */
export const hasRounds = (product: Pick<AnyProduct, 'kind' | 'asset'>): boolean =>
  accepts(kindOf(product), 'asset') && product.asset?.type === 'fund';

export const isMonthDay = (day: number): boolean => Number.isInteger(day) && day >= 1 && day <= 31;
export const isPlanAmount = (amount: number): boolean => isPrice(amount) && amount > 0;

const twoDigits = (value: number): string => String(value).padStart(2, '0');
/** 年をまたいで数えられる、月の番号 */
const indexOf = (month: string): number =>
  Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthAt = (index: number): string =>
  `${String(Math.floor(index / 12))}-${twoDigits((index % 12) + 1)}`;
export const monthAfter = (month: string, months: number): string =>
  monthAt(indexOf(month) + months);

const START = '2000-01';
/** 設定した日。その日がない月は月末 */
const dayIn = (month: string, day: number): CalendarDate =>
  addMonths(`${START}-${twoDigits(day)}` as CalendarDate, indexOf(month) - indexOf(START));

/** 積立の、約定の日 */
export function settlesOn(
  month: string,
  day: number,
  asset: Pick<Asset, 'settlesNextDay'> | undefined,
): CalendarDate {
  const ordered = businessDayFrom(dayIn(month, day));
  return asset?.settlesNextDay ? nextBusinessDay(ordered) : ordered;
}
/** 決算日。休みなら次の営業日。再投資は、この日の基準価額で買う */
export const distributedOn = (month: string, { day }: Pick<Distribution, 'day'>): CalendarDate =>
  businessDayFrom(dayIn(month, day));

export const trackOf = (
  { rounds = [] }: Pick<AnyProduct, 'rounds'>,
  lotId: string,
  kind: RoundKind,
): RoundTrack => rounds.find(({ id }) => id === lotId)?.[kind] ?? {};

/** もう済んだ月か */
export const isDone = ({ until, done = [] }: RoundTrack, month: string): boolean =>
  (until !== undefined && month <= until) || done.includes(month);

const inOrder = <T extends RoundTerm>(terms: readonly T[] = []): T[] =>
  [...terms].sort((a, b) => (a.from < b.from ? -1 : 1));

/** 計算に使える設定。古い順。範囲を外れたものは入れない */
const planTerms = ({ plans }: Pick<Lot, 'plans'>): PlanTerm[] =>
  inOrder(plans).filter(({ amount, day }) => isPlanAmount(amount) && isMonthDay(day));

/** いまの積立。やめていれば undefined */
export const planOf = (lot: Pick<Lot, 'plans'>): PlanTerm | undefined => {
  const last = planTerms(lot).at(-1);
  return last?.until === undefined ? last : undefined;
};
/** 分配金を再投資しているか */
export const reinvestOf = ({ reinvests }: Pick<Lot, 'reinvests'>): RoundTerm | undefined => {
  const last = inOrder(reinvests).at(-1);
  return last?.until === undefined ? last : undefined;
};

/** 使える決算日。月がなければ、再投資の回もない */
export function distributionOf(asset: Asset | undefined): Distribution | undefined {
  const { distribution } = asset ?? {};
  const months = distribution?.months.filter(isMonth) ?? [];
  return distribution && isMonthDay(distribution.day) && months.length > 0
    ? { ...distribution, months }
    : undefined;
}

/**
 * まだ済んでいない回を、月の順に返す。終わりのない設定なら終わらないので、呼ぶ側で止める
 * @param since この月より前は調べない
 * @returns 回と、日を替える前の日
 */
function* openRounds(
  product: Pick<AnyProduct, 'asset' | 'rounds'>,
  lot: Lot,
  kind: RoundKind,
  since = '',
): Generator<{ readonly round: Round; readonly planned: CalendarDate }> {
  const { asset } = product;
  const distribution = distributionOf(asset);
  if (kind === 'reinvest' && !distribution) return;
  const track = trackOf(product, lot.id, kind);
  const done = new Set(track.done);
  const moved = new Map(track.moved?.map((each) => [each.month, each]));
  const terms: readonly (RoundTerm & Partial<PlanTerm>)[] =
    kind === 'plan' ? planTerms(lot) : inOrder(lot.reinvests);
  for (const [index, term] of terms.entries()) {
    const next = terms[index + 1];
    const start = [
      ...[term.from, since],
      ...(track.until ? [monthAfter(track.until, 1)] : []),
      // 始まりの数にもう入っている月は、飛ばす。休みで次の月にずれるものがあるので、前の月から見る
      ...(lot.boughtOn ? [monthAfter(lot.boughtOn.slice(0, 7), -1)] : []),
    ];
    const end = [term.until, next && monthAfter(next.from, -1)].filter(
      (each) => each !== undefined,
    );
    const last = end.sort()[0];
    let month = start.sort().at(-1) ?? term.from;
    for (; last === undefined || month <= last; month = monthAfter(month, 1)) {
      if (done.has(month)) continue;
      if (distribution && kind === 'reinvest') {
        if (!distribution.months.includes(Number(month.slice(5)))) continue;
      }
      const planned =
        kind === 'plan'
          ? settlesOn(month, term.day ?? 1, asset)
          : distributedOn(month, distribution ?? { day: 1 });
      const { on = planned, tries = 0 } = moved.get(month) ?? {};
      if (lot.boughtOn !== undefined && on < lot.boughtOn) continue;
      const amount = kind === 'plan' && term.amount !== undefined && { amount: term.amount };
      const round = { ...{ kind, lotId: lot.id, month, on }, ...amount };
      yield { round: { ...round, isStopped: tries > MAX_TRIES }, planned };
    }
  }
}

/** まだ済んでいない月。`last` の月まで */
export function openMonths(product: AnyProduct, lot: Lot, kind: RoundKind, last: string): string[] {
  const found: string[] = [];
  for (const { round } of openRounds(product, lot, kind)) {
    if (round.month > last) break;
    found.push(round.month);
  }
  return found;
}

/** 日の順。同じ日なら、積立が先 */
const inDays = (a: Round, b: Round): number =>
  a.on === b.on ? (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) : a.on < b.on ? -1 : 1;

/**
 * 値段を待っている回。古い順。基準価額は、その日の夜に出るので、次の日になってから入れる
 */
export function dueRounds(product: AnyProduct, today: CalendarDate): Round[] {
  if (!hasRounds(product)) return [];
  if (product.disposedOn !== undefined || product.deletedAt !== undefined) return [];
  const found: Round[] = [];
  for (const lot of (product.lots ?? []).slice(0, MAX_SEEN_LOTS)) {
    for (const kind of ['plan', 'reinvest'] as const) {
      let count = 0;
      for (const { round, planned } of openRounds(product, lot, kind)) {
        if (planned >= today || count >= MAX_DUE) break;
        if (round.on >= today) continue;
        found.push(round);
        count += 1;
      }
    }
  }
  return found.sort(inDays);
}

/** 今日以後の、はじめの回。設定がなければ undefined */
export function nextRound(
  product: AnyProduct,
  lot: Lot,
  kind: RoundKind,
  today: CalendarDate,
): Round | undefined {
  if (!hasRounds(product)) return undefined;
  // 休みで次の月にずれたものも見つける
  const since = monthAfter(today.slice(0, 7), -1);
  for (const { round } of openRounds(product, lot, kind, since)) {
    if (round.on >= today) return round;
  }
  return undefined;
}

/**
 * その日に分配金をもらえる口数。決算日に買った分には、分配金が出ない
 * @returns 売買が合わないか、まとめた合計の途中の日で、分からなければ undefined
 */
export function heldBefore(product: AnyProduct, lot: Lot, on: CalendarDate): number | undefined {
  if (lot.boughtOn !== undefined && lot.boughtOn >= on) return 0;
  const { asset, trades = [], tradeSums = [] } = product;
  const sums = tradeSums.filter(({ lotId }) => lotId === lot.id);
  if (sums.some(({ from, to }) => from < on && on <= to)) return undefined;
  const { quantity } = heldLot(
    {
      ...(asset && { asset }),
      lots: [lot],
      trades: trades.filter((trade) => trade.lotId === lot.id && trade.on < on),
      tradeSums: sums.filter(({ to }) => to < on),
    },
    lot,
  );
  return quantity === 0 || isHolding(quantity) ? quantity : undefined;
}

/** 分配金を計算できないわけ */
export type RoundBlock =
  /** 同じ持ち分の、それより前の回が、まだ済んでいない */
  | 'earlier-first'
  /** 前の回が、人が日を決めるのを待っている */
  | 'earlier-stopped'
  /** その日の口数が分からない */
  | 'unknown-held';

/** 再投資は、その日までの口数で決まるので、前の回から順に入れる。積立は、いつでも入れられる */
export function blockOf(
  product: AnyProduct,
  { kind, lotId, on }: Round,
  due: readonly Round[],
): RoundBlock | undefined {
  if (kind === 'plan') return undefined;
  const earlier = due.filter((each) => each.lotId === lotId && each.on < on);
  if (earlier.some(({ isStopped }) => isStopped)) return 'earlier-stopped';
  if (earlier.length > 0) return 'earlier-first';
  const lot = product.lots?.find(({ id }) => id === lotId);
  return lot && heldBefore(product, lot, on) !== undefined ? undefined : 'unknown-held';
}

/** 値段の要る日 */
export interface PastDate {
  readonly on: CalendarDate;
  /** 決算日なので、分配金の額も要る */
  readonly needsDistribution: boolean;
}

/**
 * エージェントに頼む日。古い順。何人が、いくら積み立てていても、同じ日は 1 つにする。人が決めるのを待つものは
 * 入れない
 */
export function pastDates(product: AnyProduct, today: CalendarDate): PastDate[] {
  const due = dueRounds(product, today);
  const found = new Map<CalendarDate, boolean>();
  for (const round of due) {
    if (round.isStopped) continue;
    const block = blockOf(product, round, due);
    // 前の日から順に入れてもらえば、入る
    if (block !== undefined && block !== 'earlier-first') continue;
    found.set(round.on, found.get(round.on) === true || round.kind === 'reinvest');
  }
  return [...found].map(([on, needsDistribution]) => ({ on, needsDistribution }));
}
