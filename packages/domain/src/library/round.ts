import { isHolding } from './asset.ts';
import { businessDayFrom, nextBusinessDay } from './business-day.ts';
import { addMonths, type CalendarDate } from './calendar-date.ts';
import { isMonth } from './dividend.ts';
import { isPrice } from './estimate.ts';
import { heldLot, isInside } from './holding.ts';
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
import { splitPriceDay } from './stock-split.ts';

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
export const isDone = ({ until, done = [], again = [] }: RoundTrack, month: string): boolean =>
  !again.includes(month) && ((until !== undefined && month <= until) || done.includes(month));

/** 調べる月。もう一度入れる月と、`until` より後の月だけを、古い順に返す。済んだ何年分もは数えない。`again` は古い順 */
function* monthsIn(
  until: string | undefined,
  again: ReadonlySet<string>,
  from: string,
  last: string | undefined,
): Generator<string> {
  const isInside = (month: string) => from <= month && (last === undefined || month <= last);
  if (until !== undefined) {
    for (const month of again) if (month <= until && isInside(month)) yield month;
  }
  const next = until === undefined ? from : monthAfter(until, 1);
  for (let month = next > from ? next : from; isInside(month); month = monthAfter(month, 1)) {
    yield month;
  }
}

const inOrder = <T extends RoundTerm>(terms: readonly T[] = []): T[] =>
  [...terms].sort((a, b) => (a.from < b.from ? -1 : 1));

/** 計算に使える設定。古い順。範囲を外れたものは入れない */
export const planTerms = ({ plans }: Pick<Lot, 'plans'>): PlanTerm[] =>
  inOrder(plans).filter(({ amount, day }) => isPlanAmount(amount) && isMonthDay(day));

/** いまの積立。やめていれば undefined */
export const planOf = (lot: Pick<Lot, 'plans'>): PlanTerm | undefined => {
  const last = planTerms(lot).at(-1);
  return last?.until === undefined ? last : undefined;
};
/** まだ記録する月のある積立。先の月でやめることにしていても、その月までは返す */
export function runningPlanOf(
  product: Pick<AnyProduct, 'rounds'>,
  lot: Lot,
  today: CalendarDate,
): PlanTerm | undefined {
  const track = trackOf(product, lot.id, 'plan');
  const month = today.slice(0, 7);
  const terms = planTerms(lot).filter(
    ({ until }) => until === undefined || (until >= month && !isDone(track, until)),
  );
  return terms.find(({ from }) => from <= month) ?? terms[0];
}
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
  const terms: readonly (RoundTerm & Partial<PlanTerm>)[] =
    kind === 'plan' ? planTerms(lot) : inOrder(lot.reinvests);
  // 積立も再投資もしていない持ち分のほうが多い
  if (terms.length === 0) return;
  const { asset } = product;
  const distribution = distributionOf(asset);
  if (kind === 'reinvest' && !distribution) return;
  const track = trackOf(product, lot.id, kind);
  const done = new Set(track.done);
  const again = new Set([...(track.again ?? [])].sort());
  const moved = new Map(track.moved?.map((each) => [each.month, each]));
  for (const [index, term] of terms.entries()) {
    const next = terms[index + 1];
    const start = [
      ...[term.from, since],
      // 始まりの数にもう入っている月は、飛ばす。休みで次の月にずれるものがあるので、前の月から見る
      ...(lot.boughtOn ? [monthAfter(lot.boughtOn.slice(0, 7), -1)] : []),
    ];
    const end = [term.until, next && monthAfter(next.from, -1)].filter(
      (each) => each !== undefined,
    );
    const last = end.sort()[0];
    for (const month of monthsIn(track.until, again, start.sort().at(-1) ?? term.from, last)) {
      if (done.has(month) && !again.has(month)) continue;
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

/** まだ済んでいない、はじめの月。細工した記録では何千か月もあるので、1 つ見つけたら止める */
export function firstOpenMonth(product: AnyProduct, lot: Lot, kind: RoundKind): string | undefined {
  for (const { round } of openRounds(product, lot, kind)) return round.month;
  return undefined;
}

/** その月の回が、まだ済んでいなければ返す */
export function openRoundOf(
  product: AnyProduct,
  lot: Lot,
  kind: RoundKind,
  month: string,
): Round | undefined {
  if (!hasRounds(product)) return undefined;
  for (const { round } of openRounds(product, lot, kind, month)) {
    return round.month === month ? round : undefined;
  }
  return undefined;
}

/** その月をもう一度入れるときの、再投資の回。設定が残っていなければ undefined */
export function reopenedRound(product: AnyProduct, lot: Lot, month: string): Round | undefined {
  const { moved = [] } = trackOf(product, lot.id, 'reinvest');
  // ほかの月の `again` は見ない。印がいくつあっても、掛け合わせて調べないように
  const reinvest = { until: month, again: [month], moved };
  return openRoundOf({ ...product, rounds: [{ id: lot.id, reinvest }] }, lot, 'reinvest', month);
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

/** 過ぎた回を調べる月の数。始める月として選べるのは 12 か月前までで、休みで次の月にずれるものがある */
const PASSED_MONTHS = 13;

/**
 * 設定から決まる日が過ぎて、まだ済んでいない回。約定の日を先に替えたものも入れる。`dueRounds` は古いものから決まった数で
 * 止まるので、設定を替える月の前後は、これで見る
 * @param until この日までに決まっていた回を返す
 */
export function passedRounds(
  product: AnyProduct,
  lot: Lot,
  kind: RoundKind,
  today: CalendarDate,
  until: CalendarDate,
): Round[] {
  if (!hasRounds(product)) return [];
  const since = monthAfter(today.slice(0, 7), -PASSED_MONTHS);
  const found: Round[] = [];
  for (const { round, planned } of openRounds(product, lot, kind, since)) {
    if (planned > until) break;
    found.push(round);
  }
  return found;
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
  const { asset, trades = [], tradeSums = [], stockSplits = [] } = product;
  const sums = tradeSums.filter(({ lotId }) => lotId === lot.id);
  if (sums.some(({ from, to }) => from < on && on <= to)) return undefined;
  const { quantity } = heldLot(
    {
      ...(asset && { asset }),
      lots: [lot],
      trades: trades.filter((trade) => trade.lotId === lot.id && trade.on < on),
      tradeSums: sums.filter(({ to }) => to < on),
      stockSplits: stockSplits.filter((split) => splitPriceDay(product, split) <= on),
    },
    lot,
  );
  return quantity === 0 || isHolding(quantity) ? quantity : undefined;
}

/** 値段があっても、まだ記録できないわけ */
export type RoundBlock =
  /** 同じ持ち分の、それより前の回が、まだ済んでいない。値段を入れれば進む */
  | 'earlier-first'
  /** 前の回が、人が決めるのを待っている */
  | 'earlier-stopped'
  /** その日の口数が分からない */
  | 'unknown-held'
  /** まとめた売買の途中の日で、間に足せない */
  | 'in-folded';

/** 記録できない回と、そのわけ。`due` は `dueRounds` が返した順のもの */
export function blocksOf(
  product: AnyProduct,
  due: readonly Round[],
): ReadonlyMap<Round, RoundBlock> {
  const blocks = new Map<Round, RoundBlock>();
  for (const lotId of new Set(due.map((round) => round.lotId))) {
    const lot = product.lots?.find(({ id }) => id === lotId);
    const sums = (product.tradeSums ?? []).filter((sum) => sum.lotId === lotId);
    /** これより前の日に、待っている回があるか。その中に、人が決めるものがあれば 'earlier-stopped' */
    let waiting: RoundBlock | undefined;
    /** 同じ日の回まで入れた、上の値。次の日から使う */
    let next: RoundBlock | undefined;
    let day = '';
    for (const round of due) {
      if (round.lotId !== lotId) continue;
      if (round.on !== day) waiting = next;
      day = round.on;
      let block: RoundBlock | undefined;
      if (sums.some((sum) => isInside(sum, round.on, 'buy'))) block = 'in-folded';
      else if (round.kind === 'reinvest') {
        const isKnown = () => lot && heldBefore(product, lot, round.on) !== undefined;
        block = waiting ?? (isKnown() ? undefined : 'unknown-held');
      }
      if (block) blocks.set(round, block);
      const isForPerson = round.isStopped || (block !== undefined && block !== 'earlier-first');
      next = isForPerson || next === 'earlier-stopped' ? 'earlier-stopped' : 'earlier-first';
    }
  }
  return blocks;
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
  const blocks = blocksOf(product, due);
  const found = new Map<CalendarDate, boolean>();
  for (const round of due) {
    if (round.isStopped) continue;
    const block = blocks.get(round);
    // 前の日から順に入れてもらえば、入る
    if (block !== undefined && block !== 'earlier-first') continue;
    found.set(round.on, found.get(round.on) === true || round.kind === 'reinvest');
  }
  return [...found].map(([on, needsDistribution]) => ({ on, needsDistribution }));
}
