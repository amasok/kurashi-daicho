import { timesRatios } from './asset.ts';
import { addMonths, type CalendarDate, dateInJapan } from './calendar-date.ts';
import { dividendsOf, holdDayOf, isDividendAmount, plansDividends } from './dividend.ts';
import { heldOn } from './holding.ts';
import type { Dividend, Lot, NewerProduct, Product } from './product.ts';
import { isKeptPriced, lastHoldBefore } from './stale-asset.ts';
import { ratiosToDay } from './stock-split.ts';

// 入る月が来たのに、入った額の記録がない配当 (docs/assets.md の「更新が要るもの」)。持ち分と入った額から求めるので、
// 「値段の更新だけ」のトークンには、あるかどうかも返さない

type AnyProduct = Product | NewerProduct;

export interface MissingDividend {
  /** 入る予定だった月。「2026-06」 */
  readonly month: string;
  /** 予定の、1 株 (投資信託は `per` 口) あたりの額。後で株式分割があれば、もらえる日の株数での額に直してある。もらえる日が分からず、前後どちらの額か決められなければ、ない */
  readonly amount?: number;
  readonly holdUntil?: string;
}

/** 今月を入れて、何か月分を頼むか。それより古いものは、もう頼まない */
const ASKED_MONTHS = 3;
/**
 * 「いつまで持つか」が分からない予定は、入る月のこれだけ前から持っていたときだけ頼む。もらえる日の後に買ったものを
 * 頼むと、入っていない配当が記録されるため。日本の株は、もらえる日の 2、3 か月後に入る
 */
const UNKNOWN_HOLD_MONTHS = 3;
/** この日までを月のはじめ、この日からを月末とみなす。12 月末の分は、1 月 4 日に延びる */
const [LAST_OPENING_DAY, FIRST_CLOSING_DAY] = ['04', '25'];
type Log = readonly { readonly on: CalendarDate }[];

/** 古い月から順に返す。渡す `quotes` には、まとめて入れた値段も合わせておく。登録した時期を知るのに使う */
export function missingDividends(product: AnyProduct, today: CalendarDate): MissingDividend[] {
  if (!product.dividends?.length || !plansDividends(product)) return [];
  const rounds = dividendsOf(product);
  // 持ち分の計算は重いので、記録のない月があるときだけにする
  const months = unpaidMonths(rounds, product.dividendLog ?? [], indexOf(today));
  if (months.length === 0 || !isKeptPriced(product)) return [];
  const since = registeredOn(product);
  return months.flatMap((index): MissingDividend[] => {
    const month = monthAt(index);
    const start = `${month}-01` as CalendarDate;
    // 登録した月の分は、登録の前に入ったのかどうかが分からない
    if (since === undefined || since >= start) return [];
    const due = rounds.flatMap((round) => {
      if (round.month !== monthNumber(index)) return [];
      const day = holdDayFor(round, start);
      return day < today && receivedOn(product, day, month) ? [{ round, day }] : [];
    });
    if (due.length === 0) return [];
    const total = due.reduce((sum, { round, day }) => {
      const ratios = ratiosToDay(product, today, day);
      const isKnown = ratios.length === 0 || holdDayOf(round.holdUntil) !== undefined;
      return sum + (isKnown ? timesRatios(round.amount, ratios) : Number.NaN);
    }, 0);
    const amount = Number(total.toFixed(4));
    const holdUntil = due.find(({ round }) => holdDayOf(round.holdUntil))?.round.holdUntil;
    return [
      {
        month,
        ...(isDividendAmount(amount) && { amount }),
        ...(holdUntil !== undefined && { holdUntil }),
      },
    ];
  });
}

/** 年と月を、続きの番号にする */
const indexOf = (on: string): number => Number(on.slice(0, 4)) * 12 + Number(on.slice(5, 7)) - 1;
const monthNumber = (index: number): number => (index % 12) + 1;
const monthAt = (index: number): string =>
  `${String(Math.floor(index / 12))}-${String(monthNumber(index)).padStart(2, '0')}`;

/**
 * 記録のない月。同じ月の記録を先に当て、余った記録は、前後 1 か月にずれて入ったものとみなす。毎月か 3 か月ごとに
 * 入るものの記録を、隣の月の分と取り違えないように、頼む月の前後も一緒に当てる
 */
function unpaidMonths(rounds: readonly Pick<Dividend, 'month'>[], log: Log, now: number): number[] {
  const counts = new Map<number, number>();
  for (const { month } of rounds) counts.set(month, (counts.get(month) ?? 0) + 1);
  const left = new Map<number, number>();
  const first = now - ASKED_MONTHS + 1;
  const oldest = monthAt(first - 3);
  const slip = slipOf(log);
  for (const { on } of log) {
    // どの資産でも毎回通るので、使わない古い記録は、文字のまま比べて外す
    if (on < oldest) continue;
    const entered = indexOf(on);
    const meant = entered + slip(on);
    // 隣の月に予定がなければ、延びたのでも早まったのでもない
    const index = counts.has(monthNumber(meant)) ? meant : entered;
    left.set(index, (left.get(index) ?? 0) + 1);
  }
  const unpaid: number[] = [];
  for (let index = first - 1; index <= now + 1; index += 1) {
    const count = counts.get(monthNumber(index));
    if (count === undefined) continue;
    const paid = left.get(index) ?? 0;
    if (paid === 0) unpaid.push(index);
    // 同じ月の 2 回分を、分けて記録していることがある
    else left.set(index, Math.max(0, paid - count));
  }
  return unpaid.filter((index) => {
    const beside = [index - 1, index + 1].find((each) => (left.get(each) ?? 0) > 0);
    if (beside !== undefined) left.set(beside, (left.get(beside) ?? 0) - 1);
    return beside === undefined && index >= first && index <= now;
  });
}

/**
 * 休みで、隣の月にずれて入った記録の見分け方。月末に入ることが多ければ、月のはじめのものは前の月の分、月のはじめに
 * 入ることが多ければ、月末のものは次の月の分とみなす
 * @returns 入った日から、何か月ずらして数えるか
 */
function slipOf(log: Log): (on: CalendarDate) => -1 | 0 | 1 {
  const isOpening = (on: CalendarDate) => on.slice(8) <= LAST_OPENING_DAY;
  const isClosing = (on: CalendarDate) => on.slice(8) >= FIRST_CLOSING_DAY;
  let [opening, closing] = [0, 0];
  for (const { on } of log) {
    if (isOpening(on)) opening += 1;
    else if (isClosing(on)) closing += 1;
  }
  if (closing > 0 && closing >= opening) return (on) => (isOpening(on) ? -1 : 0);
  return (on) => (opening > closing && isClosing(on) ? 1 : 0);
}

/** その月に入る配当が、もらえる日 */
const holdDayFor = (round: Dividend, start: CalendarDate): CalendarDate =>
  lastHoldBefore(round, addMonths(start, 1)) ?? addMonths(start, -UNKNOWN_HOLD_MONTHS);

/** その日に持っていて、分配金を受け取る持ち分があるか。再投資するものの分は、買い増しとして記録する */
const receivedOn = (product: AnyProduct, day: CalendarDate, month: string): boolean =>
  (product.lots ?? []).some((lot) => !isReinvested(lot, month) && heldOn(product, lot, day));

const isReinvested = ({ reinvests = [] }: Pick<Lot, 'reinvests'>, month: string): boolean =>
  reinvests.some(({ from, until }) => from <= month && (until === undefined || month <= until));

/** 遅くとも、いつには登録してあったか。登録した日は残していないので、確かめた時刻のいちばん古いものを使う */
function registeredOn({ asset, agent, quotes, dividends }: AnyProduct): CalendarDate | undefined {
  const times = [
    ...(quotes ?? []).map(({ checkedAt }) => checkedAt),
    ...(dividends ?? []).map(({ checkedAt }) => checkedAt),
    ...(asset?.dividendsCheckedAt === undefined ? [] : [asset.dividendsCheckedAt]),
    ...(agent?.action === 'added' ? [agent.at] : []),
  ];
  return times.length > 0 ? dateInJapan(Math.min(...times)) : undefined;
}
