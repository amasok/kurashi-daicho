import {
  addDays,
  addMonths,
  ASSET_TYPES,
  assetTotal,
  type AssetType,
  balanceDifference,
  balancesOf,
  type CalendarDate,
  calendarMonthsBetween,
  dollarAmountInYen,
  type HeldLot,
  heldLots,
  historiesIn,
  isAtPar,
  isDollar,
  isEmptied,
  isKnownAssetType,
  isUnsorted,
  keepsBalance,
  latestBalance,
  type LotFigures,
  lotFigures,
  lotOnDay,
  PAR,
  type Quote,
  quoteOnDay,
  quotesOf,
  tradedYen,
  withAssumedRates,
} from '@torisetsu/domain/library';
import { latestRate, rateOn, type UsdRate } from '@torisetsu/domain/rates';
import { isAsset } from './asset-input.ts';
import {
  type AssetKeeper,
  balanceFigures,
  estimatedIn,
  isInDollars,
  isOneOf,
  listAssets,
  lotsIn,
  showsMoney,
} from './assets.ts';
import type { Holder } from './ports.ts';
import { rateGuide } from './rate-input.ts';
import type { ProductEntry } from './state.ts';

// 資産の合計の、月ごとの移り変わり (docs/assets.md の「推移」)。いまある記録だけから計算し、何も保存しない。
// 今日の棒は、`listAssets` の額をそのまま使うので、「お金」の合計と必ず同じになる

/** 1 度に見せる月の数 */
export const TREND_MONTHS = 12;

/** 合計に入れられなかったわけ */
type Gap =
  /** その日までの値段がない */
  | 'price'
  /** その日までの残高がない */
  | 'balance'
  /** その日の数か、持ち始めた日が分からない */
  | 'quantity'
  /** その日のドル円のレートがない */
  | 'rate';

/** 1 つの持ち分の、ある日の額 */
interface Point {
  readonly figures: LotFigures;
  /** `figures.value` があれば undefined */
  readonly gap: Gap | undefined;
  /** 使った値段か残高が、その月のものではない */
  readonly isOld: boolean;
  /** 買った日が分からず、前から持っていたとみなした */
  readonly isUndated: boolean;
  /** 取得額を、いまのレートで計算した */
  readonly isEstimated: boolean;
}

/** 持ち分 (残高で持つものは、口座) 1 つ */
interface Source {
  readonly entry: ProductEntry;
  readonly isAccount: boolean;
  /** その日に持っていなければ undefined */
  readonly pointOn: (on: CalendarDate) => Point | undefined;
  /** `after` より後に、買った額から売った額を引いた円。分からなければ undefined */
  readonly tradedIn: (after: CalendarDate, until: CalendarDate) => number | undefined;
  /**
   * 手放した月の、`tradedIn` にあたる額。`left` は、手放した日にまだ持っていたので、手放した額と合わせて決める。
   * 手放す前に売り切っていれば、手放した額は、もう売買に入っている
   */
  readonly partedIn: (after: CalendarDate, disposedOn: CalendarDate) => number | undefined | 'left';
  /** 額が出せる、いちばん古い日。なければ undefined */
  readonly since: CalendarDate | undefined;
}

export interface Trend {
  readonly today: CalendarDate;
  /** 額の出せる、いちばん古い日。1 つもなければ undefined */
  readonly since: CalendarDate | undefined;
  /** 額の出せる月の数。今月も入れる */
  readonly count: number;
  readonly groups: readonly (readonly Source[])[];
  /** 今日の額。持ち分の並びは `groups` と同じ */
  readonly now: ReadonlyMap<Source, Point>;
  readonly hasDollars: boolean;
  /** しぼる前の持ち分がすべて残っている銘柄。手放した額を、分けずに使える */
  readonly whole: ReadonlySet<ProductEntry>;
}

/** 前の月との差。3 つを足すと、必ず `amount` になる */
export interface TrendChange {
  readonly amount: number;
  /** 買い足した額から、売った額を引いたもの。現金・預金と MMF は、残高の増減 */
  readonly traded: number;
  /** 値動き。為替の分も入る */
  readonly moved: number;
  /** 片方の月にしか額がないか、売り買いの額が分からず、どちらとも言えない分 */
  readonly other: number;
}

export interface TrendType {
  readonly type: AssetType;
  readonly value: number;
  /** 海外株か ETF かを、まだ分けていないものが入っている */
  readonly isUnsorted: boolean;
}

export interface TrendMonth {
  /** 月の終わりの日。今月は今日 */
  readonly on: CalendarDate;
  /** 評価額の合計。何も持っていなければ 0。持っているのに、1 つも求められなければ undefined */
  readonly value: number | undefined;
  /**
   * 入れたお金。評価額から、差の分かる持ち分の「取得額との差」を引いたもの。取得額のないものと分からないものは、
   * 評価額と同じとみなす。差の分かる持ち分が 1 つもなければ undefined
   */
  readonly invested: number | undefined;
  /** `ASSET_TYPES` の順。0 円のものは入れない */
  readonly types: readonly TrendType[];
  /** どちらかの月の合計がなければ undefined */
  readonly change: TrendChange | undefined;
  /** 合計に入れたが、確かでないものの数 */
  readonly unsure: {
    readonly oldPrices: number;
    readonly oldBalances: number;
    readonly undated: number;
    /** 取得額が分からず、評価額と同じとみなした */
    readonly uncosted: number;
    readonly estimated: number;
  };
  /** 合計に入れていないものの数 */
  readonly missing: Readonly<Record<Gap, number>>;
}

const monthOf = (on: CalendarDate): string => on.slice(0, 7);
const earliest = (days: readonly (CalendarDate | undefined)[]): CalendarDate | undefined =>
  days
    .filter((day) => day !== undefined)
    .sort()
    .at(0);

/** その月の終わりの日。`back` が 0 なら今日 */
const endOf = (today: CalendarDate, back: number): CalendarDate =>
  back === 0 ? today : addDays(addMonths(`${monthOf(today)}-01` as CalendarDate, 1 - back), -1);

/** @param used 使った値段か残高の日。個人向け国債にはない */
function pointOf(
  entry: ProductEntry,
  on: CalendarDate,
  quantity: number | undefined,
  figures: LotFigures,
  used: CalendarDate | undefined,
  part: Partial<Pick<Point, 'isUndated' | 'isEstimated'>> = {},
): Point {
  const { asset } = entry.product;
  const { value, dollars } = figures;
  const isAccount = keepsBalance(asset);
  if (value === undefined) {
    const gap =
      dollars?.value !== undefined
        ? 'rate'
        : isAccount
          ? 'balance'
          : quantity === undefined
            ? 'quantity'
            : 'price';
    return { figures, gap, isOld: false, isUndated: false, isEstimated: false };
  }
  return {
    ...{ figures, gap: undefined, isUndated: false, isEstimated: false, ...part },
    isOld: used !== undefined && monthOf(used) < monthOf(on),
  };
}

const UNKNOWN: Point = {
  ...{ figures: { value: undefined, cost: undefined }, gap: 'quantity' },
  ...{ isOld: false, isUndated: false, isEstimated: false },
};

/** 同じ日のものを、何度も探し直さない */
function onceADay<T>(find: (on: CalendarDate) => T): (on: CalendarDate) => T {
  const found = new Map<CalendarDate, T>();
  return (on) => {
    if (found.has(on)) return found.get(on) as T;
    const made = find(on);
    found.set(on, made);
    return made;
  };
}

function accountSource(
  entry: ProductEntry,
  today: CalendarDate,
  rates: readonly UsdRate[],
): Source {
  const { product } = entry;
  const balanceOn = onceADay((on) => latestBalance(product, on));
  /** 残高の増減を、`on` のレートで円にする */
  const changeIn = (from: number | undefined, to: number | undefined, on: CalendarDate) => {
    if (from === undefined || to === undefined) return undefined;
    const difference = balanceDifference(to, from);
    if (!isDollar(product.asset)) return difference;
    const sen = (on === today ? latestRate(rates, on) : rateOn(rates, on))?.sen;
    const yen = dollarAmountInYen(Math.abs(difference), sen);
    return yen === undefined || difference >= 0 ? yen : -yen;
  };
  return {
    ...{ entry, isAccount: true },
    pointOn: (on) =>
      pointOf(
        entry,
        on,
        undefined,
        balanceFigures(product, on, rates, rateOn(rates, on)?.sen),
        balanceOn(on)?.on,
      ),
    tradedIn: (after, until) => changeIn(balanceOn(after)?.amount, balanceOn(until)?.amount, until),
    // 残った額は、どこへ移しても、残高が減った分とみなす
    partedIn: (after, disposedOn) => changeIn(balanceOn(after)?.amount, 0, disposedOn),
    since: balancesOf(product, today).at(0)?.on,
  };
}

function lotSource(
  entry: ProductEntry,
  held: HeldLot,
  counted: ReturnType<typeof withAssumedRates<ProductEntry['product']>>,
  today: CalendarDate,
  rates: readonly UsdRate[],
  shared: {
    readonly historyOf: ReturnType<typeof historiesIn>;
    readonly quoteOn: (on: CalendarDate) => Quote | undefined;
    readonly firstQuote: CalendarDate | undefined;
    readonly isCounted: (lotId: string) => boolean;
  },
): Source {
  const { product, by } = counted;
  const { start } = held;
  const { historyOf, quoteOn, firstQuote, isCounted } = shared;
  const isPar = isAtPar(product.asset);
  const isUndated = start.boughtOn === undefined;
  const isEstimated =
    by.size > 0 &&
    [
      start,
      ...(product.trades ?? []).filter(({ lotId }) => lotId === start.id),
      ...(product.tradeSums ?? []).filter(({ lotId }) => lotId === start.id),
    ].some((item) => by.get(item) === 'now');
  // 値段が動かないので、値段からは、いつから持っていたかの手がかりが得られない
  const firstKnown = isPar ? (start.boughtOn ?? historyOf(start).steps[0]?.step.on) : undefined;
  const tradedIn = (after: CalendarDate, until: CalendarDate) =>
    tradedYen(
      ...([product, start, after, until === today ? undefined : until, historyOf] as const),
      isCounted,
    );
  return {
    ...{ entry, isAccount: false },
    pointOn: (on) => {
      if (isPar && (firstKnown === undefined || on < firstKnown)) {
        return isUndated ? UNKNOWN : undefined;
      }
      const lot = lotOnDay(product, held, on, historyOf);
      if (lot === 'none') return undefined;
      if (lot === 'unknown') return UNKNOWN;
      const quote = isPar ? undefined : quoteOn(on);
      const price = isPar ? PAR : quote?.price;
      const figures = lotFigures(product, lot, price, rateOn(rates, on)?.sen);
      return pointOf(entry, on, lot.quantity, figures, quote?.on, { isUndated, isEstimated });
    },
    tradedIn,
    partedIn: (after, disposedOn) =>
      lotOnDay(product, held, disposedOn, historyOf) === 'none'
        ? tradedIn(after, disposedOn)
        : 'left',
    since: isPar
      ? firstKnown
      : firstQuote && start.boughtOn && start.boughtOn > firstQuote
        ? start.boughtOn
        : firstQuote,
  };
}

/**
 * 月ごとの計算の元。手放したものは、手放した日の前まで数える。消したものは入れない
 * @param entries 絞っている保管庫のもの
 */
export function trendOf(
  entries: readonly ProductEntry[],
  chosen: readonly Holder[],
  today: CalendarDate,
  rates: readonly UsdRate[],
  keeps: AssetKeeper,
): Trend {
  const list = listAssets(entries, chosen, today, true, rates, keeps);
  const rows = new Map(list.rows.map((row) => [row.entry, row]));
  const guide = rateGuide(rates, today);
  const now = new Map<Source, Point>();
  const whole = new Set<ProductEntry>();
  const groups = entries
    .filter((entry) => isAsset(entry) && showsMoney(entry) && entry.product.deletedAt === undefined)
    .map((entry) => {
      const { product } = entry;
      const counted = withAssumedRates(product, guide);
      // 売り切ったものも、前の月には入れる
      const all = keepsBalance(product.asset) ? lotsIn(product) : heldLots(counted.product);
      const kept = all.filter((lot) => isOneOf(chosen, lot) && keeps(product, lot));
      if (kept.length === all.length) whole.add(entry);
      const ids = new Set(kept.map(({ id }) => id));
      const shared = {
        isCounted: (lotId: string) => ids.has(lotId),
        historyOf: historiesIn(counted.product),
        quoteOn: onceADay((on) => quoteOnDay(product, on)),
        firstQuote: quotesOf(product, today).at(0)?.on,
      };
      const row = rows.get(entry);
      /** 細工した記録では、同じ ID の持ち分が 2 つあることがある */
      const taken = new Set<number>();
      return kept.map((held) => {
        const source = keepsBalance(product.asset)
          ? accountSource(entry, today, rates)
          : lotSource(entry, held, counted, today, rates, shared);
        const index = isEmptied(held)
          ? -1
          : (row?.lots.findIndex(
              ({ id, quantity }, at) =>
                id === held.id && quantity === held.quantity && !taken.has(at),
            ) ?? -1);
        taken.add(index);
        const [lot, figures] = [row?.lots[index], row?.figures[index]];
        if (lot && figures && !isEmptied(lot)) {
          const used = keepsBalance(product.asset)
            ? latestBalance(product, today)?.on
            : isAtPar(product.asset)
              ? undefined
              : shared.quoteOn(today)?.on;
          const isEstimated = estimatedIn(counted, [lot], [figures]).length > 0;
          now.set(source, pointOf(entry, today, lot.quantity, figures, used, { isEstimated }));
        }
        return source;
      });
    });
  const since = earliest(
    groups.flat().map((source) => {
      const { disposedOn } = source.entry.product;
      // 手放した後の値段しかなければ、額の出せる月がない
      return disposedOn && source.since && source.since >= disposedOn ? undefined : source.since;
    }),
  );
  return {
    ...{ today, groups, now, whole },
    hasDollars: groups.flat().some(({ entry }) => isInDollars(entry)),
    since,
    count: since === undefined || since > today ? 1 : calendarMonthsBetween(since, today) + 1,
  };
}

type Points = ReadonlyMap<Source, Point>;

const pointsOn = ({ groups, now, today }: Trend, on: CalendarDate): Points =>
  on === today
    ? now
    : new Map(
        groups.flat().flatMap((source) => {
          const { disposedOn } = source.entry.product;
          if (disposedOn !== undefined && disposedOn <= on) return [];
          const point = source.pointOn(on);
          return point ? [[source, point] as const] : [];
        }),
      );

/**
 * 1 度に見せる分の月。古い順で、いちばん古い記録より前の月は入れない
 * @param page 0 なら、今月まで。1 つ増えるごとに 12 か月さかのぼる
 */
export function trendMonths(trend: Trend, page: number): TrendMonth[] {
  const first = page * TREND_MONTHS;
  const last = Math.min(first + TREND_MONTHS, trend.count) - 1;
  if (last < first) return [];
  // 差を出すために、1 つ前の月から計算する
  let before = pointsOn(trend, endOf(trend.today, last + 1));
  const months: TrendMonth[] = [];
  for (let back = last; back >= first; back -= 1) {
    const on = endOf(trend.today, back);
    const points = pointsOn(trend, on);
    months.push(monthFrom(trend, on, points, before, endOf(trend.today, back + 1)));
    before = points;
  }
  return months;
}

function monthFrom(
  trend: Trend,
  on: CalendarDate,
  points: Points,
  before: Points,
  after: CalendarDate,
): TrendMonth {
  const all = [...points.values()];
  const { value = all.length === 0 ? 0 : undefined, gain } = assetTotal(
    all.map(({ figures }) => figures),
  );
  const valued = [...points].filter(([, { gap }]) => gap === undefined);
  const count = (isCounted: (point: Point, source: Source) => boolean) =>
    valued.filter(([source, point]) => isCounted(point, source)).length;
  const gaps = (name: Gap) => all.filter(({ gap }) => gap === name).length;
  // 記録の始まりより前は、持っていなかったのか、書いていないだけなのか分からない
  const isBeforeAll = trend.since === undefined || after < trend.since;
  const hasBefore =
    before.size === 0 ? !isBeforeAll : [...before.values()].some(({ gap }) => gap === undefined);
  return {
    ...{ on, value, types: typesIn(valued) },
    invested: value !== undefined && gain ? value - gain.amount : undefined,
    change:
      value !== undefined && hasBefore
        ? changeBetween(trend, before, points, after, on)
        : undefined,
    unsure: {
      oldPrices: count(({ isOld }, { isAccount }) => isOld && !isAccount),
      oldBalances: count(({ isOld }, { isAccount }) => isOld && isAccount),
      undated: count(({ isUndated }) => isUndated),
      uncosted: count(({ figures }) => figures.cost === undefined && !figures.isCostless),
      estimated: count(({ isEstimated, figures }) => isEstimated && figures.cost !== undefined),
    },
    missing: {
      ...{ price: gaps('price'), balance: gaps('balance') },
      ...{ quantity: gaps('quantity'), rate: gaps('rate') },
    },
  };
}

function typesIn(valued: readonly (readonly [Source, Point])[]): TrendType[] {
  const sums = new Map<AssetType, TrendType>();
  for (const [{ entry }, { figures }] of valued) {
    const { asset } = entry.product;
    const name = asset?.type ?? 'other';
    const type = isKnownAssetType(name) ? name : 'other';
    const sum = sums.get(type);
    sums.set(type, {
      type,
      value: (sum?.value ?? 0) + (figures.value ?? 0),
      isUnsorted: (sum?.isUnsorted ?? false) || isUnsorted(asset),
    });
  }
  return ASSET_TYPES.flatMap((type) => {
    const sum = sums.get(type);
    return sum && sum.value > 0 ? [sum] : [];
  });
}

function changeBetween(
  { groups, whole, today }: Trend,
  before: Points,
  points: Points,
  after: CalendarDate,
  on: CalendarDate,
): TrendChange {
  let [traded, moved, other] = [0, 0, 0];
  const add = (difference: number, flow: number | undefined) => {
    if (flow === undefined) other += difference;
    else {
      traded += flow;
      moved += difference - flow;
    }
  };
  /** 持っていなければ 0、額が分からなければ undefined */
  const valueIn = (all: Points, source: Source) => {
    const point = all.get(source);
    return point ? point.figures.value : 0;
  };
  for (const sources of groups) {
    const { disposedOn } = sources[0]?.entry.product ?? {};
    // 手放した後に残っている記録は、数えない
    if (disposedOn !== undefined && disposedOn <= after) continue;
    // 時計の進んだ端末で手放したものも、今日の合計からは外れている
    if (disposedOn !== undefined && (disposedOn <= on || on === today)) {
      const left = [];
      for (const source of sources) {
        const from = valueIn(before, source);
        const flow = source.partedIn(after, disposedOn);
        if (flow === 'left') left.push({ source, from });
        else add(-(from ?? 0), from === undefined ? undefined : flow);
      }
      if (left.length > 0) {
        add(
          -left.reduce((sum, { from }) => sum + (from ?? 0), 0),
          left.some(({ from }) => from === undefined)
            ? undefined
            : soldYen(
                left.map(({ source }) => source),
                whole,
                after,
                disposedOn,
              ),
        );
      }
      continue;
    }
    for (const source of sources) {
      const [from, to] = [valueIn(before, source), valueIn(points, source)];
      const isKnown = from !== undefined && to !== undefined;
      // 前の月にも今月にも持っていなくても、その間に買って売った分の損得がある
      add((to ?? 0) - (from ?? 0), isKnown ? source.tradedIn(after, on) : undefined);
    }
  }
  return { amount: traded + moved + other, traded, moved, other };
}

/**
 * 持ったまま手放した分の、その月の売り買い。売ったか満期の額がなければ、値動きと分けられない
 * @param sources 手放した日に、まだ持っていたもの。その前に売り切った持ち分は、売買の記録だけで決まる
 */
function soldYen(
  sources: readonly Source[],
  whole: ReadonlySet<ProductEntry>,
  after: CalendarDate,
  disposedOn: CalendarDate,
): number | undefined {
  const entry = sources[0]?.entry;
  const { how, amount } = entry?.product.disposal ?? {};
  if (!entry || amount === undefined || !(how === 'sold' || how === 'matured')) return undefined;
  // 手放した額は銘柄に 1 つなので、しぼった分がいくらかは分からない
  if (!whole.has(entry)) return undefined;
  let total = -amount;
  for (const source of sources) {
    const yen = source.tradedIn(after, disposedOn);
    if (yen === undefined) return undefined;
    total += yen;
  }
  return total;
}
