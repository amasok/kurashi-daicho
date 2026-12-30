import type { CalendarDate } from './calendar-date.ts';
import type { Distribution, Lot, NewerProduct, Product } from './product.ts';
import { distributedOn, isDone, monthAfter, type RoundKind, settlesOn, trackOf } from './round.ts';

// 積立と再投資を、どの月の分から始めるか・やめるかの決まり (docs/assets.md の「積立と再投資」)。画面とエージェントで同じ

type WithRounds = Pick<Product | NewerProduct, 'rounds'>;

/** 選べる、はじめの月 */
export interface MonthChoice {
  readonly month: string;
  /** 約定の日か、決算日 */
  readonly on: CalendarDate;
}

/** さかのぼって選べる月の数と、先の月の数 */
const [PAST_MONTHS, COMING_MONTHS] = [12, 12];

/** もう済んだ月と、買った日より前の月は出さない。始まりの数と 2 重にならないように、日付も見せて選んでもらう */
function monthChoices(
  product: WithRounds,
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
  product: WithRounds,
  lot: Lot,
  { day, settlesNextDay }: { readonly day: number; readonly settlesNextDay: boolean },
  today: CalendarDate,
): MonthChoice[] =>
  monthChoices(product, lot, 'plan', today, (month) => settlesOn(month, day, { settlesNextDay }));

export const reinvestMonths = (
  product: WithRounds,
  lot: Lot,
  { day, months }: Distribution,
  today: CalendarDate,
): MonthChoice[] =>
  monthChoices(product, lot, 'reinvest', today, (month) =>
    months.includes(Number(month.slice(5))) ? distributedOn(month, { day }) : undefined,
  );

/** 選んでいなければ、次に来る月。始まりの数には、いままでの分がもう入っていることが多いため */
export const chosenMonth = (
  chosen: string,
  choices: readonly MonthChoice[],
  today: CalendarDate,
): string | undefined =>
  (choices.find(({ month }) => month === chosen) ?? choices.find(({ on }) => on >= today))?.month;
