import type { AgentToken } from '@torisetsu/crypto';
import {
  type CalendarDate,
  chosenMonth,
  type Distribution,
  distributionOf,
  dueRounds,
  hasRounds,
  heldLot,
  isEqual,
  type Lot,
  MAX_LOTS,
  type MonthChoice,
  nextRound,
  passedRounds,
  pastDates,
  planKey,
  planMonths,
  planOf,
  type PlanInput,
  type PlanProblem,
  type Product,
  reinvestMonths,
  reinvestOf,
  type Round,
  runningPlanOf,
  sameContent,
  uncheckedItems,
  withPlan,
} from '@torisetsu/domain/library';
import { allRead } from './all-read.ts';
import { holdsAsset, shownLot } from './assets.ts';
import { chooseLot } from './lot-choice.ts';
import { type RecordPlan, recordToNamed } from './named-target.ts';
import type { AgentSession, SealedProduct, ToolDependencies } from './ports.ts';
import type { ShowPrices } from './price-sheets.ts';
import { summaryOf } from './products.ts';
import { type AssetsRefusal, refusesAssets } from './records.ts';

/** 形と長さは、もう確かめてある。`id` か `name` の片方だけと、`monthly` か `reinvest` の少なくとも片方がある */
export interface FundPlanToSet {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly lotId?: string | undefined;
  readonly holder?: string | undefined;
  readonly account?: string | undefined;
  readonly wrapper?: string | undefined;
  /** `stop` がなければ、`amount` と `day` がどちらもある */
  readonly monthly?: MonthlyToSet | undefined;
  /** `day` と `months` は、両方あるか、どちらもないか */
  readonly reinvest?: ReinvestToSet | undefined;
  /** 過ぎた回が、いまの口数に入っていないと、人に確かめた */
  readonly pastChecked?: boolean | undefined;
  readonly cursor?: string | undefined;
}

type Chosen = 'id' | 'name' | 'cursor' | 'lotId' | 'holder' | 'account' | 'wrapper';

interface Startable {
  /** はじめの月か、やめる月。なければ、次に来る月 */
  readonly from?: string | undefined;
  readonly stop?: true | undefined;
}
interface MonthlyToSet extends Startable {
  readonly amount?: number | undefined;
  readonly day?: number | undefined;
  readonly settlesNextDay?: boolean | undefined;
}
interface ReinvestToSet extends Startable {
  readonly day?: number | undefined;
  readonly months?: readonly number[] | undefined;
}

export type FundPlanRefusal =
  | AssetsRefusal
  | 'cannot-delete'
  | 'not-fund'
  | 'disposed-asset'
  /** 決算日が、まだ入っていない */
  | 'no-distribution-days'
  /** 決算の月が減る */
  | 'drops-distributions'
  | 'invalid-plan'
  | 'too-many-terms'
  | 'too-large';

const PROBLEMS = {
  invalid: 'invalid-plan',
  changed: 'invalid-plan',
  'too-many-terms': 'too-many-terms',
  'too-large': 'too-large',
} as const satisfies Record<PlanProblem, FundPlanRefusal>;

type Found = { readonly product: ReturnType<typeof summaryOf> };
type FundPlanAnswer = Found &
  (
    | {
        readonly status: 'ambiguous-lot' | 'missing-lot';
        readonly lots: readonly ReturnType<typeof shownLot>[];
      }
    | {
        /** その月は選べない */
        readonly status: 'wrong-month';
        readonly kind: 'monthly' | 'reinvest';
        readonly months: readonly MonthChoice[];
      }
    | {
        readonly status: 'past-rounds';
        readonly pastRounds: readonly ReturnType<typeof shownRound>[];
      }
    | ({ readonly status: 'unchanged' } & ReturnType<typeof settingOf>)
  );
type Planned = RecordPlan<FundPlanRefusal, FundPlanAnswer, SetPlan>;
type SetPlan = ReturnType<typeof setOf> & {
  /** 確かめたうえで、増えたか、変わった回 */
  readonly pastRounds?: readonly ReturnType<typeof shownRound>[];
};

/** 投資信託の持ち分の、毎月の積立と分配金の再投資を決める (docs/assets.md の「積立と再投資」) */
export async function setFundPlan(
  dependencies: ToolDependencies,
  session: AgentSession,
  token: AgentToken,
  input: FundPlanToSet,
) {
  const closed = refusesAssets(session);
  if (closed) return { refusal: closed };
  // やめた設定は、待っている分が済むと消える。持ち分などを消すのと同じ許可にする
  const isStopping = [input.monthly, input.reinvest].some((each) => each?.stop);
  if (isStopping && !session.canDelete) return { refusal: 'cannot-delete' } as const;
  const { monthly, reinvest } = input;
  return recordToNamed(dependencies, session, token, input, {
    asked: [
      ...['set_fund_plan', input.name, input.lotId, input.holder, input.account, input.wrapper],
      ...[monthly?.amount, monthly?.day, monthly?.from, monthly?.settlesNextDay, monthly?.stop],
      ...[reinvest?.day, reinvest?.months, reinvest?.from, reinvest?.stop],
    ],
    holds: holdsAsset,
    otherwise: 'not-fund',
    plan: (product, sealed, at, today, show): Planned =>
      planned(product, sealed, input, session.canDelete, at, today, show),
    shows: ['asset'],
  });
}

function planned(
  product: Product,
  sealed: SealedProduct,
  input: FundPlanToSet,
  canDelete: boolean,
  at: number,
  today: CalendarDate,
  show: ShowPrices,
): Planned {
  // どれに決めるかは、`recordToNamed` と `chooseLot` が使う
  const own: Omit<FundPlanToSet, Chosen> = input;
  const { monthly: givenMonthly, reinvest: givenReinvest, pastChecked, ...rest } = own;
  allRead(rest);
  if (!hasRounds(product)) return { refusal: 'not-fund' };
  if (product.disposedOn !== undefined) return { refusal: 'disposed-asset' };
  const shown = { product: summaryOf(sealed, show(sealed.id, product), today) };
  const chosen = chooseLot(product, input);
  if (!('lot' in chosen)) return { answer: { ...chosen, ...shown } };
  const { lot } = chosen;

  const monthly = monthlyInput(product, lot, givenMonthly, today);
  if ('months' in monthly) return { answer: { ...monthly, ...shown } };
  const reinvest = reinvestInput(product, lot, givenReinvest, today);
  if ('refusal' in reinvest) return reinvest;
  if ('months' in reinvest) return { answer: { ...reinvest, ...shown } };
  const change: PlanInput = { ...monthly, ...reinvest };
  const isDropping = losesDistributions(product, change.distribution);
  if (isDropping && !canDelete) return { refusal: 'drops-distributions' };

  const after = withPlan(product, lot.id, change, at);
  if (typeof after === 'string') return { refusal: PROBLEMS[after] };
  if (sameContent(product, after)) {
    return { answer: { status: 'unchanged', ...settingOf(product, lot.id, today), ...shown } };
  }
  const past = pastRoundsOf(product, after, lot, change, today);
  if (past.length > 0 && !pastChecked) {
    return { answer: { status: 'past-rounds', pastRounds: past.map(shownRound), ...shown } };
  }
  const isStopping = [givenMonthly, givenReinvest].some((each) => each?.stop);
  return {
    after,
    action: isStopping || isDropping ? 'empty' : 'edit',
    unchecked: [
      // 頼めなくなった再投資の回の印も残す
      ...uncheckedItems(after),
      // 約定の日か決算日だけを変えたときも、この設定を確かめてもらう
      ...(change.plan || change.reinvest || !isEqual(product.asset, after.asset)
        ? [planKey(lot.id)]
        : []),
    ],
    done: (written) => ({
      ...setOf(written, lot.id, today, show),
      ...(past.length > 0 && { pastRounds: past.map(shownRound) }),
    }),
  };
}

type WrongMonth = Extract<FundPlanAnswer, { readonly status: 'wrong-month' }>;
const wrongMonth = (
  kind: WrongMonth['kind'],
  months: readonly MonthChoice[],
): Omit<WrongMonth, 'product'> => ({ status: 'wrong-month', kind, months });

/**
 * 渡された月か、次に来る月。前の設定の日がもう過ぎて、値段を待っている月は、渡されなければ選ばない。
 * @returns 選べない月なら undefined
 */
function monthOf(
  given: string | undefined,
  choices: readonly MonthChoice[],
  waiting: readonly Round[],
  today: CalendarDate,
): string | undefined {
  if (given !== undefined) return choices.find(({ month }) => month === given)?.month;
  const open = choices.filter(({ month }) => !waiting.some((round) => round.month === month));
  return chosenMonth('', open, today);
}
/** 前の設定の日が今日までに来て、まだ済んでいない回。今日の分は、もう注文が出ていることが多い */
const waitingFor = (product: Product, lot: Lot, kind: Round['kind'], today: CalendarDate) =>
  passedRounds(product, lot, kind, today, today);

/** もうやめる月が決まっている設定の、終わりの月。続いているか、設定がなければ undefined */
const endOf = (terms: readonly { readonly until?: string }[] = []): string | undefined =>
  terms
    .flatMap(({ until }) => until ?? [])
    .sort()
    .at(-1);

/** やめる月がもう決まっていても、それより前の月からやめ直せる */
const isEarlier = (from: string | undefined, end: string | undefined): boolean =>
  from !== undefined && end !== undefined && from <= end;

/** もうその通りなら、`plan` を入れない。送り直しで、設定を増やしたり、済んだ月を断ったりしないため */
function monthlyInput(
  product: Product,
  lot: Lot,
  given: MonthlyToSet | undefined,
  today: CalendarDate,
): Pick<PlanInput, 'plan' | 'settlesNextDay'> | Omit<WrongMonth, 'product'> {
  const usual = product.asset?.settlesNextDay ?? false;
  if (!given) return { settlesNextDay: usual };
  const { from, stop, amount: givenAmount, day: givenDay, ...others } = given;
  const { settlesNextDay = usual, ...rest } = others;
  allRead(rest);
  const before = planOf(lot);
  const last = lot.plans?.at(-1);
  if (stop && !before && !isEarlier(from, endOf(lot.plans))) return { settlesNextDay };
  // やめる月は、いままでの日で数える
  const amount = stop ? last?.amount : givenAmount;
  const day = stop ? last?.day : givenDay;
  if (amount === undefined || day === undefined) return { settlesNextDay };
  const isSame = before?.amount === amount && before.day === day;
  if (!stop && isSame && (from === undefined || from === before.from)) return { settlesNextDay };
  const choices = planMonths(product, lot, { day, settlesNextDay }, today);
  const month = monthOf(from, choices, waitingFor(product, lot, 'plan', today), today);
  if (month === undefined) return wrongMonth('monthly', choices);
  return { settlesNextDay, plan: stop ? { stopsAt: month } : { amount, day, from: month } };
}

function reinvestInput(
  product: Product,
  lot: Lot,
  given: ReinvestToSet | undefined,
  today: CalendarDate,
):
  | Pick<PlanInput, 'reinvest' | 'distribution'>
  | Omit<WrongMonth, 'product'>
  | { readonly refusal: 'no-distribution-days' } {
  if (!given) return {};
  const { from, stop, day, months, ...rest } = given;
  allRead(rest);
  const before = reinvestOf(lot);
  if (stop && !before && !isEarlier(from, endOf(lot.reinvests))) return {};
  const changed = day === undefined || months === undefined ? undefined : { day, months };
  const distribution = changed ?? distributionOf(product.asset);
  if (!distribution) return { refusal: 'no-distribution-days' };
  const kept = changed && { distribution: changed };
  if (!stop && before && (from === undefined || from === before.from)) return { ...kept };
  const choices = reinvestMonths(product, lot, distribution, today);
  const month = monthOf(from, choices, waitingFor(product, lot, 'reinvest', today), today);
  if (month === undefined) return wrongMonth('reinvest', choices);
  return { ...kept, reinvest: stop ? { stopsAt: month } : { from: month } };
}

/** 再投資をしている持ち分があるのに、決算の月が減るか。配当の予定の回を減らすのと同じに扱う */
const losesDistributions = (
  { asset, lots = [] }: Product,
  given: Distribution | undefined,
): boolean =>
  given !== undefined &&
  lots.some(({ reinvests = [] }) => reinvests.length > 0) &&
  new Set(given.months).size < new Set(distributionOf(asset)?.months).size;

const KINDS = ['plan', 'reinvest'] as const;
/** 上限を超えた記録も読めるので、計算が増えすぎないようにする */
const SEEN_LOTS = 2 * MAX_LOTS;
const keyOf = ({ kind, lotId, month }: Round): string => `${kind} ${lotId} ${month}`;

/**
 * 過ぎた日の回のうち、この設定で増えるか、額が変わるか、なくなるもの。約定の日と決算日は銘柄の全部の持ち分に効くので、
 * ほかの持ち分の分も入れる。やめるときになくなる分は、入れない
 */
function pastRoundsOf(
  before: Product,
  after: Product,
  { id }: Pick<Lot, 'id'>,
  { plan, reinvest }: PlanInput,
  today: CalendarDate,
): Round[] {
  const isShared = !isEqual(before.asset, after.asset);
  /** 古いものから決まった数と、始める月として選べる間のもの */
  const roundsOf = (product: Product) => {
    const lots = (product.lots ?? [])
      .slice(0, SEEN_LOTS)
      .filter((lot) => isShared || lot.id === id);
    const recent = lots.flatMap((lot) =>
      KINDS.flatMap((kind) => passedRounds(product, lot, kind, today, today)),
    );
    const all = [...dueRounds({ ...product, lots }, today), ...recent];
    return new Map(all.map((round) => [keyOf(round), round]));
  };
  const [old, next] = [roundsOf(before), roundsOf(after)];
  const changeOf = ({ kind, lotId }: Round) =>
    lotId === id ? (kind === 'plan' ? plan : reinvest) : undefined;
  const isRestarted = (round: Round) => {
    const change = changeOf(round);
    return change !== undefined && 'from' in change && round.month >= change.from;
  };
  const isStopped = (round: Round) => {
    const change = changeOf(round);
    return change !== undefined && 'stopsAt' in change && round.month >= change.stopsAt;
  };
  return [
    ...[...next.values()].filter(
      // 今日の分は、まだ口数に入っていない
      (round) => round.on < today && (!old.has(keyOf(round)) || isRestarted(round)),
    ),
    ...[...old.values()].filter((round) => !next.has(keyOf(round)) && !isStopped(round)),
  ].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
}

const shownRound = ({ kind, lotId, month, on, amount }: Round) => ({
  ...{ kind: kind === 'plan' ? ('monthly' as const) : ('reinvest' as const), lotId, month, on },
  amount,
});

/** いまの設定と、次の日。金額と日を、人に確かめてもらう */
function settingOf(product: Product, lotId: string, today: CalendarDate) {
  const lot = product.lots?.find(({ id }) => id === lotId);
  if (!lot) return {};
  const plan = planOf(lot) ?? runningPlanOf(product, lot, today);
  const reinvest = reinvestOf(lot);
  const next = nextRound(product, lot, 'plan', today);
  const paid = nextRound(product, lot, 'reinvest', today);
  const { settlesNextDay = false } = product.asset ?? {};
  const distribution = distributionOf(product.asset);
  return {
    lot: shownLot(product, heldLot(product, lot)),
    monthly: plan
      ? {
          ...{ amount: plan.amount, day: plan.day, from: plan.from, until: plan.until },
          settlesNextDay,
        }
      : null,
    // 前の設定の月が残っていれば、その額になる
    nextPurchase: next && { on: next.on, amount: next.amount },
    reinvest: reinvest
      ? { from: reinvest.from, day: distribution?.day, months: distribution?.months }
      : null,
    nextDistributionOn: paid?.on,
  };
}

function setOf(
  written: Pick<SealedProduct, 'id' | 'version'> & { readonly product: Product },
  lotId: string,
  today: CalendarDate,
  show: ShowPrices,
) {
  const { product } = written;
  const asked = pastDates(product, today).map(({ on, needsDistribution }) => ({
    on,
    ...(needsDistribution && { needsDistribution }),
  }));
  return {
    status: 'set',
    ...settingOf(product, lotId, today),
    ...(asked.length > 0 && { pastDates: asked }),
    product: summaryOf(written, show(written.id, product), today),
  } as const;
}
