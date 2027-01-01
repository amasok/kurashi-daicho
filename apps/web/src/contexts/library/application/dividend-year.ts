import {
  addDays,
  addMonths,
  type Asset,
  bondOf,
  type CalendarDate,
  type Dividend,
  type DividendRecord,
  dividendsOf,
  dollarAmountInYen,
  historiesIn,
  isDollar,
  isMmf,
  isReceived,
  nextPaidIn,
  paidByLot,
  paysDividends,
  plannedByLot,
} from '@torisetsu/domain/library';
import { rateOn, type UsdRate } from '@torisetsu/domain/rates';
import { type AssetKeeper, isOneOf, lotsIn, showsMoney } from './assets.ts';
import { benefitsOfRows, type DividendRow, type UnpricedBenefit } from './dividends.ts';
import type { Holder } from './ports.ts';
import type { ProductEntry } from './state.ts';

// 配当の、暦の 1 年の月ごとの額 (docs/assets.md の「月ごとの棒」)。入った額は、記録と、記録のない過ぎた予定から、
// これからの額は `dividendRows` から求める

/**
 * 手取りを、その日のレートで円にする。その日のレートがなければ、ほかの日のもので埋めない
 * @returns 手取りが入っていないか、円に直せなければ undefined
 */
export const receivedYen = (
  asset: Asset | undefined,
  { received, on }: Pick<DividendRecord, 'received' | 'on'>,
  rates: readonly UsdRate[],
): number | undefined => {
  if (received === undefined || !isReceived(asset, received)) return undefined;
  return isDollar(asset) ? dollarAmountInYen(received, rateOn(rates, on)?.sen) : received;
};

/**
 * 額に入れられなかったわけ
 * - `count`: 手取りがなく、もらえる日の株数も分からないので、計算できない
 * - `rate`: その日のレートが分からない
 * - `share`: しぼった分がいくらか、分けられない
 * - `past`: 去年より前の予定で、記録がない。予定は毎年変わるので、いまの予定からは計算しない
 */
export type UnpaidReason = 'count' | 'rate' | 'share' | 'past';

type Found =
  | { readonly yen: number; readonly way: 'received' | 'shared' | 'computed' | 'assumed' }
  | { readonly reason: UnpaidReason };

/** しぼった後に残る、入った額の記録 1 件か、記録のない過ぎた予定の 1 か月分 */
export interface PaidDividend {
  readonly entry: ProductEntry;
  /** 記録がなければ、予定の月の終わりの日 */
  readonly on: CalendarDate;
  /** 記録の ID。記録がなければ undefined */
  readonly recordId?: string | undefined;
  /**
   * 円の手取りか、額に入れられないわけ
   * - `received`: 記録した手取り
   * - `shared`: 記録した手取りを、もらえる日の持ち分の割合で分けた目安
   * - `computed`: 手取りの記録がないので、1 株あたりの額と、もらえる日の株数から計算した目安
   * - `assumed`: 記録がないので、予定の額と、もらえる日の株数から計算した目安
   */
  readonly found: Found;
}

const sum = (values: readonly number[]): number => values.reduce((all, each) => all + each, 0);
const isKnown = (yen: number | undefined): yen is number => yen !== undefined;

/** 割合で分ける。端数は前から順に寄せるので、どう分けても、全部の分を足すと元の額になる */
function partOf(yen: number, weights: readonly number[], isKept: readonly boolean[]): number {
  const whole = weights.reduce((all, weight) => all + BigInt(weight), 0n);
  let [passed, given, part] = [0n, 0n, 0n];
  weights.forEach((weight, index) => {
    passed += BigInt(weight);
    const until = (BigInt(yen) * passed) / whole;
    if (isKept[index]) part += until - given;
    given = until;
  });
  return Number(part);
}

/**
 * 記録 1 件の、しぼった分の額
 * @param isKept 持ち分ごとに、しぼった後に残るか。1 つは残る
 * @returns もらえる日に、残した持ち分をまだ持っていなければ undefined
 */
function foundIn(
  product: ProductEntry['product'],
  record: DividendRecord,
  isKept: readonly boolean[],
  rates: readonly UsdRate[],
  historyOf: ReturnType<typeof historiesIn>,
): Found | undefined {
  const { asset } = product;
  const received = receivedYen(asset, record, rates);
  const isShared = isKept.includes(false);
  if (received !== undefined && !isShared) return { yen: received, way: 'received' };
  const usdSen = rateOn(rates, record.on)?.sen;
  const nets = paidByLot(product, record, usdSen, historyOf);
  const kept = nets.filter((_, index) => isKept[index]);
  // だれも持っていなかった日の記録なら、買った日か売買の記録が合っていない
  const isOwned = nets.some((net) => net !== 0);
  // ほかの持ち分のことが分からなくても、残した持ち分がもらっていないことは分かる
  if (isShared && isOwned && kept.every((net) => net === 0)) return undefined;
  if (isDollar(asset) && usdSen === undefined) return { reason: 'rate' };
  if (received === undefined) {
    return isOwned && kept.every(isKnown)
      ? { yen: sum(kept), way: 'computed' }
      : { reason: 'count' };
  }
  return nets.every(isKnown) && sum(nets) > 0
    ? { yen: partOf(received, nets, isKept), way: 'shared' }
    : { reason: 'share' };
}

/**
 * 記録のない予定の、1 か月分の額
 * @param on 予定の月の終わりの日。ドル建ては、この日のレートで円にする
 * @returns もらえる日に、残した持ち分を持っていなければ undefined
 */
function assumedIn(
  product: ProductEntry['product'],
  plans: readonly Dividend[],
  on: CalendarDate,
  isKept: readonly boolean[],
  rates: readonly UsdRate[],
  historyOf: ReturnType<typeof historiesIn>,
): Found | undefined {
  const usdSen = rateOn(rates, on)?.sen;
  const nets = plans.flatMap((plan) =>
    plannedByLot(product, plan, on, usdSen, historyOf).filter((_, index) => isKept[index]),
  );
  if (nets.every((net) => net === 0)) return undefined;
  if (isDollar(product.asset) && usdSen === undefined) return { reason: 'rate' };
  return nets.every(isKnown) ? { yen: sum(nets), way: 'assumed' } : { reason: 'count' };
}

/** 一昨年から今年までの過ぎた月のうち、予定があって、その月に入った記録のないもの */
function unrecordedIn(
  entry: ProductEntry,
  log: readonly DividendRecord[],
  today: CalendarDate,
): { readonly on: CalendarDate; readonly plans: readonly Dividend[] }[] {
  if (!isShown(entry)) return [];
  const dividends = dividendsOf(entry.product);
  const months = new Set(dividends.map(({ month }) => month));
  const logged = new Set(log.map(({ on }) => on.slice(0, 7)));
  const start = `${String(yearOf(today) - 2)}-01-01` as CalendarDate;
  return Array.from({ length: 24 + monthOf(today) - 1 }, (_, index) => addMonths(start, index))
    .filter((first) => {
      if (!months.has(monthOf(first)) || first.slice(0, 7) > lastMonthOf(entry)) return false;
      // 予定の月とは 1 か月ずれて入ることがある。その月にも予定があれば、そちらの分とみなす
      return ![-1, 0, 1].some((shift) => {
        const near = addMonths(first, shift);
        return logged.has(near.slice(0, 7)) && (shift === 0 || !months.has(monthOf(near)));
      });
    })
    .map((first) => ({
      on: addDays(addMonths(first, 1), -1),
      plans: dividends.filter(({ month }) => month === monthOf(first)),
    }));
}

/** ゴミ箱のものと、額を読めないものは見せない */
const isShown = (entry: ProductEntry): boolean =>
  entry.product.deletedAt === undefined && paysDividends(entry.product) && showsMoney(entry);
/** 見せる記録。先の日付のものは入れない */
const paidLogOf = (entry: ProductEntry, today: CalendarDate): readonly DividendRecord[] =>
  isShown(entry) ? (entry.product.dividendLog ?? []).filter(({ on }) => on <= today) : [];
/** 見せる記録が 1 つでもあるか */
export const hasPaid = (entries: readonly ProductEntry[], today: CalendarDate): boolean =>
  entries.some((entry) => paidLogOf(entry, today).length > 0);

/**
 * 実際に入った額。手放したものと、売り切ったものの分も入る。去年と今年の過ぎた予定は、記録がなくても、もらえる日まで
 * 持っていれば入れる
 * @param entries 絞っている保管庫のもの
 * @param chosen `holderChoice` の `chosen`
 * @param rates 端末にある、すべてのレート
 * @param keeps しぼる条件
 */
export function listPaid(
  entries: readonly ProductEntry[],
  chosen: readonly Holder[],
  today: CalendarDate,
  rates: readonly UsdRate[],
  keeps: AssetKeeper,
): PaidDividend[] {
  return entries.flatMap((entry): PaidDividend[] => {
    const { product } = entry;
    const log = paidLogOf(entry, today);
    const unrecorded = unrecordedIn(entry, log, today);
    if (log.length === 0 && unrecorded.length === 0) return [];
    const lots = isMmf(product.asset) ? lotsIn(product) : (product.lots ?? []);
    // 持ち分を消した銘柄は、だれのものだったか分からない。残っていないことにはせず、数だけを伝える
    const isKept =
      lots.length > 0
        ? lots.map((lot) => isOneOf(chosen, lot) && keeps(product, lot))
        : [keeps(product, undefined), ...(chosen.length > 0 ? [false] : [])];
    if (!isKept.includes(true)) return [];
    const historyOf = historiesIn(product);
    return [
      ...log.map((record) => ({
        ...{ on: record.on, recordId: record.id },
        found: foundIn(product, record, isKept, rates, historyOf),
      })),
      ...unrecorded.map(({ on, plans }) => {
        const found = assumedIn(product, plans, on, isKept, rates, historyOf);
        const isPast = found && yearOf(on) < yearOf(today) - 1;
        return { on, recordId: undefined, found: isPast ? ({ reason: 'past' } as const) : found };
      }),
    ].flatMap(({ found, ...each }) => (found ? [{ entry, ...each, found }] : []));
  });
}

const yearOf = (date: CalendarDate): number => Number(date.slice(0, 4));
const monthOf = (date: CalendarDate): number => Number(date.slice(5, 7));
const inMonth = (year: number, month: number): string =>
  `${String(year)}-${String(month).padStart(2, '0')}`;

/** 去年より前の、記録のない予定のほかに、見せるものがあるか */
export const showsPaid = (paid: readonly PaidDividend[]): boolean =>
  paid.some((each) => !isFor(each, 'past'));

/** 選べる年。記録か、去年の予定から計算した分のある、いちばん古い年から、来年まで */
export function dividendYears(paid: readonly PaidDividend[], today: CalendarDate): number[] {
  const now = yearOf(today);
  const first = paid
    .filter((each) => !isFor(each, 'past'))
    .reduce((least, { on }) => Math.min(least, yearOf(on)), now);
  return Array.from({ length: now + 2 - first }, (_, index) => first + index);
}

interface Sums {
  /** 実際に入った手取りと、記録のない過ぎた予定 */
  readonly paid: number;
  /** これから入る予定の、税引き後の目安 */
  readonly planned: number;
  readonly benefit: number;
  readonly total: number;
}
export interface DividendYearMonth extends Sums {
  readonly month: number;
  /** `paid` に、計算したか分けた目安が入っている */
  readonly isAbout: boolean;
}
export interface DividendYear {
  /** 1 月から 12 月まで */
  readonly months: readonly DividendYearMonth[];
  /** `months` を足したもの */
  readonly total: Sums;
  /** 今年と来年だけ、予定がある */
  readonly isPlanned: boolean;
  /** 優待を積んだか。`isPlanned` でなければ積まない */
  readonly isStacked: boolean;
  /** 月の決まらない優待の円。どの月にも、合計にも入れていない */
  readonly undated: number;
  /** 円に直せない優待 */
  readonly unpriced: readonly UnpricedBenefit[];
  /** 額に入れられなかった記録と予定。古い月から */
  readonly missing: Readonly<Record<UnpaidReason, readonly PaidDividend[]>>;
  /** `total.paid` のうち、手取りの記録がなく、計算した円 */
  readonly computed: number;
  /** 記録がなく、予定から計算して `total.paid` に入れたもの。古い月から */
  readonly assumed: readonly PaidDividend[];
  /** `assumed` の円の合計 */
  readonly assumedYen: number;
  /** しぼった分だけに分けた目安が、入った額に入っているか */
  readonly isShared: boolean;
  /** ドルで入って、円に直したものがあるか */
  readonly hasDollars: boolean;
}

/**
 * @param rows 選んだ人の、条件に当てはまる持ち分 (`dividendRows`)
 * @param paid 同じ人と条件でしぼった、入った額 (`listPaid`)
 * @param stacks 優待も積むか
 */
export function dividendYear(
  rows: readonly DividendRow[],
  paid: readonly PaidDividend[],
  year: number,
  today: CalendarDate,
  stacks: boolean,
): DividendYear {
  const isPlanned = year === yearOf(today) || year === yearOf(today) + 1;
  const isStacked = stacks && isPlanned;
  const mine = paid.filter(({ on }) => yearOf(on) === year);
  const planned = isPlanned ? rows.flatMap((row) => plannedIn(row, year, today)) : [];
  const months = Array.from({ length: 12 }, (_, index): DividendYearMonth => {
    const month = index + 1;
    const paidThen = mine.filter(({ on }) => monthOf(on) === month);
    const sums = {
      paid: sum(paidThen.map(yenOf)),
      planned: sum(planned.map((each) => (each.month === month ? each.net : 0))),
      benefit: isStacked ? sum(rows.map((row) => row.benefitMonths.byMonth[index] ?? 0)) : 0,
    };
    return {
      ...{ month, ...sums, total: sums.paid + sums.planned + sums.benefit },
      isAbout: paidThen.some(
        ({ found }) => 'way' in found && ['computed', 'shared', 'assumed'].includes(found.way),
      ),
    };
  });
  const sumOf = (name: keyof Sums) => sum(months.map((each) => each[name]));
  const byDay = (keeps: (each: PaidDividend) => boolean) =>
    mine.filter(keeps).sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
  const missing = (reason: UnpaidReason) => byDay((each) => isFor(each, reason));
  const assumed = byDay((each) => isWay(each, 'assumed'));
  return {
    ...{ months, isPlanned, isStacked },
    total: {
      ...{ paid: sumOf('paid'), planned: sumOf('planned') },
      ...{ benefit: sumOf('benefit'), total: sumOf('total') },
    },
    undated: isStacked ? sum(rows.map((row) => row.benefitMonths.undated)) : 0,
    unpriced: isStacked ? benefitsOfRows(rows).unpriced : [],
    missing: {
      ...{ count: missing('count'), rate: missing('rate') },
      ...{ share: missing('share'), past: missing('past') },
    },
    assumed,
    assumedYen: sum(assumed.map(yenOf)),
    computed: sum(mine.filter((each) => isWay(each, 'computed')).map(yenOf)),
    isShared: mine.some((each) => isWay(each, 'shared')),
    hasDollars: mine.some(({ entry, found }) => isDollar(entry.product.asset) && 'yen' in found),
  };
}

export const yenOf = ({ found }: PaidDividend): number => ('yen' in found ? found.yen : 0);
const isWay = ({ found }: PaidDividend, way: Extract<Found, { way: string }>['way']): boolean =>
  'way' in found && found.way === way;

const isFor = ({ found }: PaidDividend, reason: UnpaidReason): boolean =>
  'reason' in found && found.reason === reason;

const lastMonthOf = ({ product }: ProductEntry): string =>
  bondOf(product.asset)?.maturesOn.slice(0, 7) ?? '9999-12';

/** その年に入る予定を、持ち分ごとに。今年は、まだ入っていないものだけ。来年は、どの回も 1 度ずつ */
export function plannedIn({ entry, lots }: DividendRow, year: number, today: CalendarDate) {
  const log = entry.product.dividendLog ?? [];
  const isNow = year === yearOf(today);
  return lots
    .flatMap(({ dividend }) => dividend.payments)
    .filter(({ dividend }) =>
      isNow
        ? yearOf(nextPaidIn(dividend, log, today)) === year
        : inMonth(year, dividend.month) <= lastMonthOf(entry),
    )
    .map(({ dividend: { month }, net }) => ({ entry, month, net }));
}
