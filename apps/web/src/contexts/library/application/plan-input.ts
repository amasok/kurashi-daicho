import {
  blocksOf,
  type CalendarDate,
  type DatedPrice,
  distributedOn,
  distributionOf,
  dueRounds,
  isDone,
  isMonthDay,
  isPlanAmount,
  type Lot,
  monthAfter,
  type NewerProduct,
  parseCalendarDate,
  type PlanInput,
  planOf,
  type PlanTerm,
  type Product,
  reinvestOf,
  type Round,
  type RoundBlock,
  type RoundKind,
  settlesOn,
  trackOf,
} from '@torisetsu/domain/library';
import { assetsIn } from './assets.ts';
import { parsePrice, parseUnitPrice } from './price.ts';
import { type LibraryState, type ProductEntry, vaultOf } from './state.ts';

// 積立と再投資の、設定と、足りない日の値段の入力 (docs/assets.md の「積立と再投資」)。日付の計算は domain の `round.ts`

type AnyProduct = Product | NewerProduct;

/** 「2027-01」を「2027年1月」に */
export const monthName = (month: string): string =>
  `${month.slice(0, 4)}年${String(Number(month.slice(5, 7)))}月`;

export interface PlanFields {
  readonly saves: 'yes' | 'no';
  readonly amount: string;
  readonly day: string;
  /** どの月の分から。空なら、まだ選んでいない */
  readonly from: string;
  readonly settles: 'same' | 'next';
  readonly reinvests: 'yes' | 'no';
  readonly paidDay: string;
  readonly paidMonths: readonly number[];
  readonly reinvestFrom: string;
}

export function planFields(product: Pick<AnyProduct, 'asset'>, lot: Lot): PlanFields {
  const plan = planOf(lot);
  const { distribution, settlesNextDay } = product.asset ?? {};
  return {
    saves: plan ? 'yes' : 'no',
    amount: plan ? String(plan.amount) : '',
    day: String(plan?.day ?? 1),
    ...{ from: '', reinvestFrom: '' },
    settles: settlesNextDay ? 'next' : 'same',
    reinvests: reinvestOf(lot) ? 'yes' : 'no',
    paidDay: String(distribution?.day ?? 1),
    paidMonths: distribution?.months ?? [],
  };
}

/** 選べる、はじめの月 */
export interface MonthChoice {
  readonly month: string;
  readonly on: CalendarDate;
}

/** さかのぼって選べる月の数と、先の月の数 */
const [PAST_MONTHS, COMING_MONTHS] = [12, 12];

/** もう済んだ月と、買った日より前の月は出さない。始まりの数と 2 重にならないように、日付も見せて選んでもらう */
function monthChoices(
  product: Pick<AnyProduct, 'rounds'>,
  lot: Lot,
  kind: RoundKind,
  today: CalendarDate,
  dayOf: (month: string) => CalendarDate | undefined,
): MonthChoice[] {
  const track = trackOf(product, lot.id, kind);
  const now = today.slice(0, 7);
  return Array.from({ length: PAST_MONTHS + COMING_MONTHS + 1 }, (_, index) =>
    monthAfter(now, index - PAST_MONTHS),
  ).flatMap((month) => {
    const on = dayOf(month);
    if (!on || isDone(track, month) || (lot.boughtOn !== undefined && on < lot.boughtOn)) return [];
    return [{ month, on }];
  });
}

export const planMonths = (
  product: AnyProduct,
  lot: Lot,
  { day, settles }: Pick<PlanFields, 'day' | 'settles'>,
  today: CalendarDate,
): MonthChoice[] =>
  monthChoices(product, lot, 'plan', today, (month) =>
    settlesOn(month, Number(day), { settlesNextDay: settles === 'next' }),
  );

export const reinvestMonths = (
  product: AnyProduct,
  lot: Lot,
  { paidDay, paidMonths }: Pick<PlanFields, 'paidDay' | 'paidMonths'>,
  today: CalendarDate,
): MonthChoice[] =>
  monthChoices(product, lot, 'reinvest', today, (month) =>
    paidMonths.includes(Number(month.slice(5)))
      ? distributedOn(month, { day: Number(paidDay) })
      : undefined,
  );

/** 選んでいなければ、次に来る月。始まりの数には、いままでの分がもう入っていることが多いため */
export const chosenMonth = (
  chosen: string,
  choices: readonly MonthChoice[],
  today: CalendarDate,
): string | undefined =>
  (choices.find(({ month }) => month === chosen) ?? choices.find(({ on }) => on >= today))?.month;

/** 積立を足すか、額か日を替えるか、やめるか、はじめの月を選び直した。どれでもなければ、前のままにする */
export function changesPlan(
  { saves, amount, day, from }: PlanFields,
  before: PlanTerm | undefined,
): boolean {
  if (saves === 'no') return before !== undefined;
  return (
    before === undefined ||
    parsePrice(amount) !== before.amount ||
    Number(day) !== before.day ||
    from !== ''
  );
}
export const changesReinvest = (
  { reinvests, reinvestFrom }: PlanFields,
  isReinvesting: boolean,
): boolean => (reinvests === 'yes') !== isReinvesting || (isReinvesting && reinvestFrom !== '');

export type PlanMistake = 'amount' | 'from' | 'paidMonths' | 'reinvestFrom';

/** @returns 決まりに合わなければ、直してもらう欄 */
export function toPlan(
  input: PlanFields,
  product: AnyProduct,
  lot: Lot,
  today: CalendarDate,
): PlanInput | PlanMistake {
  const { saves, reinvests, paidMonths } = input;
  const before = planOf(lot);
  const amount = parsePrice(input.amount);
  const day = Number(input.day);
  if (saves === 'yes' && (amount === undefined || !isPlanAmount(amount) || !isMonthDay(day))) {
    return 'amount';
  }
  if (reinvests === 'yes' && paidMonths.length === 0) return 'paidMonths';
  const hasPlanChange = changesPlan(input, before);
  const isReinvesting = reinvestOf(lot) !== undefined;
  const hasReinvestChange = changesReinvest(input, isReinvesting);
  const from = chosenMonth(input.from, planMonths(product, lot, input, today), today);
  const paidFrom = chosenMonth(
    input.reinvestFrom,
    reinvestMonths(product, lot, input, today),
    today,
  );
  if (hasPlanChange && from === undefined) return 'from';
  if (hasReinvestChange && paidFrom === undefined) return 'reinvestFrom';
  const { distribution } = product.asset ?? {};
  const isPaid = reinvests === 'yes' || distribution !== undefined;
  return {
    ...(hasPlanChange &&
      from !== undefined && {
        plan: saves === 'yes' ? { amount: amount ?? 0, day, from } : { stopsAt: from },
      }),
    ...(hasReinvestChange &&
      paidFrom !== undefined && {
        reinvest: reinvests === 'yes' ? { from: paidFrom } : { stopsAt: paidFrom },
      }),
    ...(isPaid &&
      paidMonths.length > 0 && {
        distribution: { day: Number(input.paidDay), months: paidMonths },
      }),
    settlesNextDay: input.settles === 'next',
  };
}

/** 見せていた設定と、進み具合。保存するまでに変わっていないかを比べる */
export const seenPlan = (product: AnyProduct, lotId: string) => {
  const lot = product.lots?.find(({ id }) => id === lotId);
  const { asset, rounds } = product;
  return (
    lot && {
      lot,
      asset: { settlesNextDay: asset?.settlesNextDay, distribution: asset?.distribution },
      rounds: rounds?.find(({ id }) => id === lotId),
    }
  );
};
export type SeenPlan = NonNullable<ReturnType<typeof seenPlan>>;

export type PersonBlock = Exclude<RoundBlock, 'earlier-first'>;

/** 値段を待っている 1 日。同じ日に、何人かの分がある */
export interface AskedDate {
  readonly on: CalendarDate;
  readonly rounds: readonly Round[];
  readonly needsDistribution: boolean;
  /** 次の営業日を何度も頼んだので、もうエージェントには頼まない */
  readonly isStopped: boolean;
  /** 人が決めるのを待っていて、値段があっても記録できない分のわけ */
  readonly blocked: readonly PersonBlock[];
}

export function askedDates(product: AnyProduct, today: CalendarDate): AskedDate[] {
  const due = dueRounds(product, today);
  const blocks = blocksOf(product, due);
  return [...new Set(due.map(({ on }) => on))].map((on) => {
    const rounds = due.filter((round) => round.on === on);
    return {
      ...{ on, rounds },
      needsDistribution: rounds.some(({ kind }) => kind === 'reinvest'),
      isStopped: rounds.every(({ isStopped }) => isStopped),
      blocked: [
        ...new Set(
          rounds.flatMap((round) => {
            const block = blocks.get(round);
            return block === undefined || block === 'earlier-first' ? [] : [block];
          }),
        ),
      ],
    };
  });
}

/** 全部の資産の、値段を待っている日。古い順。「見るだけ」のものと直せないものは入れない */
export const askedAssets = (
  state: Pick<LibraryState, 'entries' | 'vaults'>,
  today: CalendarDate,
): { readonly entry: ProductEntry; readonly asked: AskedDate }[] =>
  assetsIn(state.entries)
    .filter((entry) => entry.locked === null && vaultOf(state, entry)?.canChange !== false)
    .flatMap((entry) => askedDates(entry.product, today).map((asked) => ({ entry, asked })))
    .sort((a, b) => (a.asked.on === b.asked.on ? 0 : a.asked.on < b.asked.on ? -1 : 1));

export interface AskedFields {
  readonly price: string;
  readonly distribution: string;
}

export function toDatedPrice(
  { price, distribution }: AskedFields,
  { on, needsDistribution }: Pick<AskedDate, 'on' | 'needsDistribution'>,
): DatedPrice | keyof AskedFields {
  const [value, paid] = [parseUnitPrice(price), parseUnitPrice(distribution)];
  if (value === undefined || value === 0) return 'price';
  if (!needsDistribution) return { on, price: value };
  // 分配金は、基準価額から出る
  return paid === undefined || paid >= value
    ? 'distribution'
    : { on, price: value, distribution: paid };
}

/** 人が決める約定の日。どの持ち分も買う前にはできない。書き間違いで、ずっと先の日にもしない */
export function toMovedDate(
  text: string,
  { lots = [] }: Pick<AnyProduct, 'lots'>,
  { on, rounds }: Pick<AskedDate, 'on' | 'rounds'>,
): CalendarDate | undefined {
  const moved = parseCalendarDate(text);
  if (!moved || moved === on) return undefined;
  const month = moved.slice(0, 7);
  if (rounds.some((round) => month < round.month || month > monthAfter(round.month, 2))) {
    return undefined;
  }
  const isEarly = rounds.some(({ lotId }) => {
    const boughtOn = lots.find(({ id }) => id === lotId)?.boughtOn;
    return boughtOn !== undefined && moved < boughtOn;
  });
  return isEarly ? undefined : moved;
}

/** 書き出しと、重なりの画面に出す、積立と再投資の設定 */
export function planTexts(lot: Pick<Lot, 'plans' | 'reinvests'>, yen: (amount: number) => string) {
  const span = ({ from, until }: { from: string; until?: string }) =>
    `${monthName(from)}の分から${until === undefined ? '' : `${monthName(until)}の分まで`}`;
  return [
    ...(lot.plans ?? []).map(
      (plan) => `積立 毎月 ${String(plan.day)} 日に ${yen(plan.amount)}（${span(plan)}）`,
    ),
    ...(lot.reinvests ?? []).map((term) => `分配金を再投資（${span(term)}）`),
  ];
}
/** 銘柄の、約定の日と決算日 */
export const settlementTexts = (asset: Product['asset']): string[] => {
  const paid = distributionOf(asset);
  return [
    ...(asset?.settlesNextDay ? ['積立は次の営業日の値段で買う'] : []),
    ...(paid ? [`決算日 ${paid.months.map(String).join('・')}月の ${String(paid.day)} 日`] : []),
  ];
};
