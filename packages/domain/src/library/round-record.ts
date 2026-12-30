import { markItemChecked, uncheckedItems } from './agent-mark.ts';
import { isHolding, isUnitPrice, perOf, scaled, yenOf } from './asset.ts';
import { nextBusinessDay } from './business-day.ts';
import type { CalendarDate } from './calendar-date.ts';
import { afterTax } from './dividend.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { itemKey, planKey, roundKey, roundOfKey } from './items.ts';
import {
  type Distribution,
  type Lot,
  type LotRounds,
  MAX_TERMS,
  type MovedRound,
  type NewerProduct,
  type PlanTerm,
  type Product,
  type RoundTerm,
  type RoundTrack,
} from './product.ts';
import { sized } from './record-input.ts';
import {
  blocksOf,
  distributionOf,
  dueRounds,
  hasRounds,
  heldBefore,
  isDone,
  isMonthDay,
  isPlanAmount,
  monthAfter,
  firstOpenMonth,
  reopenedRound,
  type Round,
  type RoundKind,
  trackOf,
} from './round.ts';
import { shortHash } from './short-hash.ts';
import {
  isTradeTaken,
  type TradeInput,
  type TradeProblem,
  withAdded,
  withinLimits,
} from './trade-record.ts';

// 積立と再投資の、設定と記録 (docs/assets.md の「積立と再投資」)。その日の値段が入ったら、買い増しにする。
// 済んだ月は、買い増しとは別に残す。買い増しは、古くなるとまとめて見えなくなり、人が消すこともあるため

/** 乱数にせず、持ち分と月で決める。2 台で同時に記録しても、1 つになる */
export const roundTradeId = ({ kind, lotId, month }: Pick<Round, 'kind' | 'lotId' | 'month'>) =>
  shortHash(`${kind} ${lotId} ${month}`);

/** 頼んだ日の答え */
export interface DatedPrice {
  readonly on: CalendarDate;
  /** `per` 口あたりの円。その日の値段がなければ、渡さない */
  readonly price?: number | undefined;
  /** 決算日なら、`per` 口あたりの、税を引く前の分配金。出なかったら 0 */
  readonly distribution?: number | undefined;
}

export type RoundProblem =
  | TradeProblem
  /** 決算日なのに、分配金の額がない */
  | 'needs-distribution'
  /** 積立の額で 1 口も買えない。値段の桁を間違えている */
  | 'no-units'
  /** それより前の日の分が、まだ入っていない */
  | 'earlier-first';

export type Filled =
  | {
      readonly product: Product;
      /** 頼んでいないか、もう済んでいる日 */
      readonly ignored: readonly CalendarDate[];
      /** 分配金が 0 か、1 口に足りずに、買い増しを足さなかった、再投資の回の印の名前。人に確かめてもらう */
      readonly empty: readonly string[];
    }
  | { readonly problem: RoundProblem; readonly on: CalendarDate | undefined };

/**
 * その日の値段で、待っていた全員の分を、買い増しとして記録する。値段がない日は、次の営業日に替える。
 * もう済んだ日が来ても、増やさない
 */
export function fillRounds(
  product: Product,
  answers: readonly DatedPrice[],
  today: CalendarDate,
  now: number,
): Filled {
  let after = product;
  const ignored: CalendarDate[] = [];
  const empty: string[] = [];
  const touched = new Set<string>();
  for (const answer of [...answers].sort((a, b) => (a.on < b.on ? -1 : 1))) {
    const due = dueRounds(after, today);
    const rounds = due.filter(({ on }) => on === answer.on);
    const next =
      answer.price === undefined
        ? withoutPrice(after, rounds)
        : filled(after, rounds, due, answer, now, empty);
    if (typeof next === 'string') return { problem: next, on: answer.on };
    if (next === after) ignored.push(answer.on);
    else for (const { lotId } of rounds) touched.add(lotId);
    after = next;
  }
  if (after === product) return { product, ignored, empty };
  const result = withinLimits(product, { ...after, editedAt: now }, [...touched]);
  return typeof result === 'string'
    ? { problem: result, on: undefined }
    : { product: result, ignored, empty };
}

/** 次の営業日を頼み直す。何度もないと言われたら、そこで止まる */
function withoutPrice(product: Product, rounds: readonly Round[]): Product {
  return rounds
    .filter(({ isStopped }) => !isStopped)
    .reduce((each, round) => {
      const { tries = 0 } = movedOf(each, round) ?? {};
      return withMoved(each, round, { on: nextBusinessDay(round.on), tries: tries + 1 });
    }, product);
}

function filled(
  product: Product,
  rounds: readonly Round[],
  due: readonly Round[],
  { price, distribution }: DatedPrice,
  now: number,
  empty: string[],
): Product | RoundProblem {
  if (!isUnitPrice(price) || price === 0 || !isHolding(perOf(product.asset))) return 'invalid';
  // 分配金は、基準価額から出る。基準価額より多ければ、値段と取り違えている
  if (distribution !== undefined && !(isUnitPrice(distribution) && distribution < price)) {
    return 'invalid';
  }
  const blocks = blocksOf(product, due);
  if (rounds.some((round) => blocks.get(round) === 'earlier-first')) return 'earlier-first';
  // 人が決めるのを待つものは残し、同じ日のほかの分は記録する
  const ready = rounds.filter((round) => !blocks.has(round));
  if (distribution === undefined && ready.some(({ kind }) => kind === 'reinvest')) {
    return 'needs-distribution';
  }
  const inputs: TradeInput[] = [];
  for (const round of ready) {
    const id = roundTradeId(round);
    if (isTradeTaken(product, id)) continue;
    const quantity = unitsOf(product, round, price, distribution);
    if (quantity === 0) {
      if (round.kind === 'plan') return 'no-units';
      // 分配金が出なかったか、1 口に足りなければ、済んだことだけを残す。持っていなければ、確かめることもない
      if (heldAt(product, round) !== 0) empty.push(roundKey(round));
      continue;
    }
    const { kind, lotId, on } = round;
    inputs.push({ id, lotId, on, kind: 'buy', quantity, price, from: kind });
  }
  const added = withAdded(product, inputs, now);
  return typeof added === 'string' ? added : ready.reduce(withDone, added);
}

/** 買えた口数。1 口に満たない分は、切り捨てる */
function unitsOf(
  product: Product,
  round: Round,
  price: number,
  distribution: number | undefined,
): number {
  const amount =
    round.kind === 'plan' ? round.amount : reinvested(product, round, distribution ?? 0);
  return Number((BigInt(amount ?? 0) * scaled(perOf(product.asset))) / scaled(price));
}

/** その日に分配金をもらえる口数 */
function heldAt(product: Product, { lotId, on }: Pick<Round, 'lotId' | 'on'>): number | undefined {
  const lot = product.lots?.find(({ id }) => id === lotId);
  return lot && heldBefore(product, lot, on);
}

/** 税を引いた分配金 (円)。特別分配金は見分けない */
export function reinvested(
  product: Product,
  round: Pick<Round, 'lotId' | 'on'>,
  distribution: number,
): number {
  const lot = product.lots?.find(({ id }) => id === round.lotId);
  const held = heldAt(product, round);
  if (!lot || held === undefined) return 0;
  const gross = yenOf([distribution, held], [perOf(product.asset)]) ?? 0;
  return afterTax(gross, product.asset, lot);
}

/** 進み具合を替える。何もなくなったら、項目ごと外す */
function withTrack(product: Product, lotId: string, kind: RoundKind, track: RoundTrack): Product {
  const { rounds = [] } = product;
  const found = rounds.find(({ id }) => id === lotId);
  const next: LotRounds = { ...(found ?? { id: lotId }), [kind]: track };
  return {
    ...product,
    rounds: found ? rounds.map((each) => (each === found ? next : each)) : [...rounds, next],
  };
}

/** 空の並びは持たない */
const trackWith = (
  track: RoundTrack,
  until: string | undefined,
  done: readonly string[],
  moved: readonly MovedRound[],
  again: readonly string[] = track.again ?? [],
): RoundTrack => {
  const left = done.filter((month) => until === undefined || month > until);
  const kept = moved.filter(
    ({ month }) =>
      again.includes(month) || ((until === undefined || month > until) && !left.includes(month)),
  );
  return {
    ...without(track, ['until', 'done', 'moved', 'again']),
    ...(until !== undefined && { until }),
    ...(left.length > 0 && { done: [...new Set(left)].sort() }),
    ...(kept.length > 0 && { moved: [...kept].sort((a, b) => (a.month < b.month ? -1 : 1)) }),
    ...(again.length > 0 && { again: [...new Set(again)].sort() }),
  };
};

/** 済んだことにする。続けて済んだ分は、1 つの月にまとめる。何年続けても、記録が大きくならないように */
function withDone(
  product: Product,
  { kind, lotId, month }: Pick<Round, 'kind' | 'lotId' | 'month'>,
) {
  const track = trackOf(product, lotId, kind);
  if (isDone(track, month)) return product;
  const { until, moved = [] } = track;
  const again = (track.again ?? []).filter((each) => each !== month);
  const done = [...(track.done ?? []), month].sort();
  // もう一度入れる月が残っていても、ほかの月は 1 つの月にまとめる
  const marked = withTrack(product, lotId, kind, { ...without(track, ['again']), done });
  const lot = product.lots?.find(({ id }) => id === lotId);
  const last = done.at(-1) ?? month;
  const open = lot && firstOpenMonth(marked, lot, kind);
  const reached =
    open === undefined || open > last ? last : done.filter((each) => each < open).at(-1);
  // 入れ直した月は `until` より前なので、戻さない
  const next = reached !== undefined && reached > (until ?? '') ? reached : until;
  return withTrack(product, lotId, kind, trackWith(track, next, done, moved, again));
}

const movedOf = (
  product: Product,
  { kind, lotId, month }: Pick<Round, 'kind' | 'lotId' | 'month'>,
): MovedRound | undefined =>
  trackOf(product, lotId, kind).moved?.find((each) => each.month === month);

function withMoved(
  product: Product,
  { kind, lotId, month }: Pick<Round, 'kind' | 'lotId' | 'month'>,
  to: Omit<MovedRound, 'month'>,
): Product {
  const track = trackOf(product, lotId, kind);
  const moved = (track.moved ?? []).filter((each) => each.month !== month);
  return withTrack(
    product,
    lotId,
    kind,
    trackWith(track, track.until, track.done ?? [], [...moved, { month, ...to }]),
  );
}

/** 買われなかった月。もう頼まない */
export const skipRound = (product: Product, round: Round, now: number): Product | 'too-large' =>
  sized(product, { ...withDone(product, round), editedAt: now });

/** 買い増しを足さずに済ませた、再投資の 1 回。人に確かめてもらう */
export interface EmptyRound {
  readonly lotId: string;
  readonly month: string;
  /** もう一度入れられるなら、その日。設定が残っていないか、手放していれば、ない */
  readonly on: CalendarDate | undefined;
}

const withAgain = (product: Product, lotId: string, again: readonly string[]): Product => {
  const track = trackOf(product, lotId, 'reinvest');
  const { until, done = [], moved = [] } = track;
  return withTrack(product, lotId, 'reinvest', trackWith(track, until, done, moved, again));
};

export const emptyRounds = (product: Product | NewerProduct): EmptyRound[] =>
  uncheckedItems(product).flatMap((key) => {
    const round = roundOfKey(key);
    const lot = product.lots?.find(({ id }) => id === round?.lotId);
    if (!round || !lot) return [];
    // 手放したものの値段は頼まないので、入れ直すと、印だけが消えてしまう
    const isGone = product.disposedOn !== undefined || product.deletedAt !== undefined;
    return [{ ...round, on: isGone ? undefined : reopenedRound(product, lot, round.month)?.on }];
  });

/**
 * もう一度入れる月を、いまの設定と売買に合わせる。もう片方で買い増してあれば、頼まない。設定が変わって
 * 頼めなくなったものは、黙って消えないように、印に戻す
 */
export function withFittedAgain(product: Product): Product {
  if (!hasRounds(product)) return product;
  let after = product;
  for (const { id: lotId, reinvest } of product.rounds ?? []) {
    const lot = product.lots?.find(({ id }) => id === lotId);
    const { again = [] } = reinvest ?? {};
    if (!lot || again.length === 0) continue;
    const isBought = (month: string) =>
      isTradeTaken(product, roundTradeId({ kind: 'reinvest', lotId, month }));
    const waiting = again.filter((month) => !isBought(month));
    const kept = waiting.filter((month) => reopenedRound(product, lot, month) !== undefined);
    const keysOf = (months: readonly string[]) => months.map((month) => roundKey({ lotId, month }));
    const [asking, lost] = [keysOf(kept), keysOf(waiting.filter((month) => !kept.includes(month)))];
    if (kept.length < again.length) after = withAgain(after, lotId, kept);
    const { agent } = after;
    if (!agent) continue;
    // また頼んでいる間は、もう片方で付いた印は要らない
    const unchecked = agent.unchecked.filter((key) => !asking.includes(key));
    after = { ...after, agent: { ...agent, unchecked: [...new Set([...unchecked, ...lost])] } };
  }
  return after;
}

/** 印の付いた回のうち、まとめた後の記録には買い増しがあるもの */
export const boughtRounds = (marked: Pick<Product, 'agent'>, product: Product): string[] =>
  uncheckedItems(marked).filter((key) => {
    const round = roundOfKey(key);
    return round && isTradeTaken(product, roundTradeId({ kind: 'reinvest', ...round }));
  });

/** 足さずに済ませた再投資を、もう一度頼む。それより後に足した分の口数は、計算し直さない */
export function reopenRound(
  product: Product,
  round: Pick<EmptyRound, 'lotId' | 'month'>,
  now: number,
): Product | 'changed' | 'too-large' {
  const isOpenable = emptyRounds(product).some(
    ({ lotId, month, on }) => lotId === round.lotId && month === round.month && on !== undefined,
  );
  if (!isOpenable) return 'changed';
  const { lotId, month } = round;
  const again = [...(trackOf(product, lotId, 'reinvest').again ?? []), month];
  const after = markItemChecked(withAgain(product, lotId, again), roundKey(round));
  return sized(product, { ...after, editedAt: now });
}

/** 人が、約定の日を決める */
export const moveRounds = (
  product: Product,
  rounds: readonly Round[],
  on: CalendarDate,
  now: number,
): Product | 'too-large' =>
  sized(product, {
    ...rounds.reduce((each, round) => withMoved(each, round, { on }), product),
    editedAt: now,
  });

/** 設定の入力。渡さなかったものは変えない。`from` は、この設定で記録する、はじめの月 */
export interface PlanInput {
  readonly plan?: PlanTerm | Stopping | undefined;
  readonly reinvest?: Pick<RoundTerm, 'from'> | Stopping | undefined;
  /** 銘柄の決算日 */
  readonly distribution?: Distribution | undefined;
  /** 積立を、注文の翌営業日の基準価額で買う。銘柄の全部の持ち分に効く */
  readonly settlesNextDay: boolean;
}
/** この月の分からは、しない */
export interface Stopping {
  readonly stopsAt: string;
}

export type PlanProblem =
  | 'invalid'
  | 'changed'
  /** まだ記録していない月の残った設定が、多すぎる */
  | 'too-many-terms'
  | 'too-large';

/** 人が、積立と再投資を決める。変えた所は、確かめたことにする */
export function setPlan(
  product: Product,
  lotId: string,
  input: PlanInput,
  now: number,
): Product | PlanProblem {
  const after = withPlan(product, lotId, input, now);
  if (typeof after === 'string') return after;
  const lotOf = ({ lots }: Product) => lots?.find(({ id }) => id === lotId);
  const keys = [
    ...(isEqual(lotOf(after), lotOf(product)) ? [] : [itemKey('lot', lotId), planKey(lotId)]),
    ...(isEqual(after.asset, product.asset) ? [] : ['asset', planKey(lotId)]),
  ];
  return keys.reduce(markItemChecked, after);
}

/**
 * 積立と再投資を決める。もう記録した月は変えない。まだ値段を待っている月は、前の設定のまま残す。人が確かめたことには
 * しないので、エージェントの印は残す
 */
export function withPlan(
  product: Product,
  lotId: string,
  { plan, reinvest, distribution, settlesNextDay }: PlanInput,
  now: number,
): Product | PlanProblem {
  const { asset, lots = [] } = product;
  const lot = lots.find(({ id }) => id === lotId);
  if (!lot || !asset) return 'changed';
  if (!hasRounds(product)) return 'invalid';
  if (plan && 'amount' in plan && !(isPlanAmount(plan.amount) && isMonthDay(plan.day))) {
    return 'invalid';
  }
  const nextAsset = {
    ...without(asset, ['settlesNextDay']),
    ...(settlesNextDay && { settlesNextDay }),
    ...(distribution && {
      distribution: {
        ...{ ...asset.distribution, day: distribution.day },
        months: [...new Set(distribution.months)].sort((a, b) => a - b),
      },
    }),
  };
  // 決算日が分からなければ、再投資の日も決まらない
  if ((distribution || (reinvest && 'from' in reinvest)) && !distributionOf(nextAsset)) {
    return 'invalid';
  }
  const plans = plan ? termsAfter(product, lot, 'plan', plan) : lot.plans;
  const reinvests = reinvest ? termsAfter(product, lot, 'reinvest', reinvest) : lot.reinvests;
  if (Math.max(plans?.length ?? 0, reinvests?.length ?? 0) > MAX_TERMS) return 'too-many-terms';
  const next: Lot = {
    ...without(lot, ['plans', 'reinvests']),
    ...(plans && plans.length > 0 && { plans }),
    ...(reinvests && reinvests.length > 0 && { reinvests }),
  };
  const changed: Product = {
    ...product,
    asset: nextAsset,
    lots: lots.map((each) => (each === lot ? next : each)),
    editedAt: now,
  };
  // 設定を替えた月の、前の設定で決めた約定の日は残さない
  const fitted = withFittedAgain(changed);
  return sized(product, plan ? withoutMoves(fitted, lotId, 'plan', startOf(plan)) : fitted);
}

const startOf = (next: RoundTerm | Stopping): string =>
  'stopsAt' in next ? next.stopsAt : next.from;

function withoutMoves(product: Product, lotId: string, kind: RoundKind, from: string): Product {
  const track = trackOf(product, lotId, kind);
  const { until, done = [], moved = [] } = track;
  const kept = moved.filter(({ month }) => month < from);
  return kept.length === moved.length
    ? product
    : withTrack(product, lotId, kind, trackWith(track, until, done, kept));
}

/** 前の設定を、その月の前で終わらせて、新しいものを足す。もう全部済んだ設定は残さない */
function termsAfter<Kind extends RoundKind>(
  product: Product,
  lot: Lot,
  kind: Kind,
  next: RoundTerm | PlanTerm | Stopping,
): NonNullable<Lot[`${Kind}s`]> {
  const from = startOf(next);
  const last = monthAfter(from, -1);
  const { until = '', again = [] } = trackOf(product, lot.id, kind);
  const kept = (lot[`${kind}s`] ?? [])
    .filter((term) => term.from < from)
    .map((term) =>
      term.until !== undefined && term.until <= last ? term : { ...term, until: last },
    )
    .filter(
      ({ from: start, until: end = last }) =>
        end > until || again.some((month) => start <= month && month <= end),
    );
  return ('stopsAt' in next ? kept : [...kept, next]) as unknown as NonNullable<Lot[`${Kind}s`]>;
}

type WithRounds = Pick<Product, 'rounds' | 'lots'>;

/**
 * 2 台の進み具合を合わせる。どちらかで済んだ月は、済んだことにする。日を替えたものは、変えたほうを、両方が
 * 変えていれば後の日を取り、人には聞かない
 * @param lots まとめた後の持ち分
 */
export function mergeRounds(
  base: WithRounds | null,
  mine: WithRounds,
  theirs: WithRounds,
  lots: readonly Lot[],
): readonly LotRounds[] | undefined {
  const ids = [...(theirs.rounds ?? []), ...(mine.rounds ?? [])].map(({ id }) => id);
  const found = [...new Set(ids)].flatMap((id): LotRounds[] => {
    const lot = lots.find((each) => each.id === id);
    if (!lot) return [];
    const [from, own, other] = [base, mine, theirs].map((version) =>
      version?.rounds?.find((each) => each.id === id),
    );
    if (isEqual(own, other)) return other ? [other] : [];
    /** 替えた日は、設定の日から数えたもの。まとめた後の設定の日が違えば、使えない */
    const isMovable = (version: WithRounds, kind: RoundKind) => (month: string) => {
      const before = version.lots?.find((each) => each.id === id);
      return kind === 'reinvest' || dayIn(before, month) === dayIn(lot, month);
    };
    const tracks = (['plan', 'reinvest'] as const).flatMap((kind) => {
      const track = mergedTrack(
        from?.[kind],
        { track: own?.[kind] ?? {}, isMovable: isMovable(mine, kind) },
        { track: other?.[kind] ?? {}, isMovable: isMovable(theirs, kind) },
      );
      return Object.keys(track).length > 0 ? [[kind, track] as const] : [];
    });
    const rest = without({ ...own, ...other, id }, ['plan', 'reinvest']);
    const both = { ...rest, ...Object.fromEntries(tracks) };
    return Object.keys(both).length > 1 ? [both] : [];
  });
  return found.length > 0 ? found : undefined;
}

/** その月の、積立の設定の日 */
const dayIn = (lot: Pick<Lot, 'plans'> | undefined, month: string): number | undefined =>
  lot?.plans?.find(({ from, until = month }) => from <= month && month <= until)?.day;

interface TrackSide {
  readonly track: RoundTrack;
  /** その月の、替えた日を使えるか */
  readonly isMovable: (month: string) => boolean;
}

function mergedTrack(
  base: RoundTrack | undefined,
  { track: mine, isMovable: isMine }: TrackSide,
  { track: theirs, isMovable: isTheirs }: TrackSide,
): RoundTrack {
  const until = [mine.until, theirs.until]
    .filter((each) => each !== undefined)
    .sort()
    .at(-1);
  const months = new Set(
    [...(mine.moved ?? []), ...(theirs.moved ?? [])].map(({ month }) => month),
  );
  const moved = [...months].flatMap((month) => {
    const [from, left, right] = [base, mine, theirs].map((track) =>
      track?.moved?.find((each) => each.month === month),
    );
    // 片方が、設定を替えて消したものは、戻さない
    if ((!left && isEqual(right, from)) || (!right && isEqual(left, from))) return [];
    const own = isMine(month) ? left : undefined;
    const other = isTheirs(month) ? right : undefined;
    if (!own || !other) return own ?? other ?? [];
    if (isEqual(own, from)) return other;
    if (isEqual(other, from)) return own;
    if (own.on !== other.on) return own.on > other.on ? own : other;
    return (own.tries ?? 0) > (other.tries ?? 0) ? own : other;
  });
  const done = [...(mine.done ?? []), ...(theirs.done ?? [])];
  // 片方が入れ直して外したものは、戻さない
  const again = [...new Set([...(mine.again ?? []), ...(theirs.again ?? [])])].filter(
    (month) =>
      !base?.again?.includes(month) ||
      (mine.again?.includes(month) && theirs.again?.includes(month)),
  );
  return trackWith({ ...mine, ...theirs }, until, done, moved, again);
}
