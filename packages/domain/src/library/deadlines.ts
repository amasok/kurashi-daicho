import {
  addMonths,
  type CalendarDate,
  calendarMonthsBetween,
  daysBetween,
} from './calendar-date.ts';
import { maturityOf } from './bond.ts';
import { holdDays } from './dividend.ts';
import { type Kind, kindOf } from './kinds.ts';
import { type Deadline, MAX_PERIOD_MONTHS, type NewerProduct, type Product } from './product.ts';
import { warrantyExpiry, warrantyName } from './warranty.ts';

type AnyProduct = Product | NewerProduct;

/** 期限が来たときの動き。手続きして更新する、自動で続く、終わるだけ */
export const DEADLINE_ACTIONS = ['renew', 'auto', 'end'] as const;
export type DeadlineAction = (typeof DEADLINE_ACTIONS)[number];

export const isKnownAction = (action: string): action is DeadlineAction =>
  DEADLINE_ACTIONS.some((known) => known === action);

/** 何日前に知らせるかの、選べるもの */
export const NOTICE_CHOICES = [365, 180, 90, 30, 7, 1] as const;
/** 初めは知らせない期限で、知らせることを選んだときの値 */
export const NOTICE_WHEN_CHOSEN: readonly number[] = [30, 7];
const MAX_NOTICE_DAYS = 3650;

/** `deadlines` と保証と、配当のために「いつまで持つか」と、債券の満期を、同じに扱うための形。動きと長さは、使える値だけにしてある */
export interface ListedDeadline {
  readonly item: 'deadline' | 'warranty' | 'dividend' | 'maturity';
  readonly id: string;
  readonly name: string;
  readonly action: DeadlineAction;
  /** 記録にある日か、保証の終わり。`dividend` の年には意味がない。自動で続くものの、次の日は `nextDueOn` */
  readonly dueOn: CalendarDate;
  readonly months?: number;
  readonly notice?: readonly number[];
}

/** 月数として使える値か。使えない値も記録には残っているので、使う所で確かめる */
export const isPeriod = (months: number | undefined): months is number =>
  Number.isInteger(months) && Number(months) >= 1 && Number(months) <= MAX_PERIOD_MONTHS;

/** 知らない動きは「終わるだけ」、長さのない `auto` は進められないので `renew` とする */
export function actionOf({ action, months }: Pick<Deadline, 'action' | 'months'>): DeadlineAction {
  if (!isKnownAction(action)) return 'end';
  return action === 'auto' && !isPeriod(months) ? 'renew' : action;
}

/** 期限と保証と、配当のために「いつまで持つか」と、債券の満期の並び。手放したか、消したかは見ない。終わりの決まらない保証は入れない。リマインダーには期限がない */
export function deadlinesOf(product: AnyProduct): ListedDeadline[] {
  if (kindOf(product) === 'todo') return [];
  const { deadlines = [], warranties, purchasedOn } = product;
  const maturity = maturityOf(product);
  return [
    ...deadlines.map((deadline): ListedDeadline => {
      const { id, name, dueOn, months, notice } = deadline;
      const action = actionOf(deadline);
      return {
        ...{ item: 'deadline', id, name, action, dueOn },
        ...(action !== 'end' && isPeriod(months) && { months }),
        ...(notice && { notice }),
      };
    }),
    ...warranties.flatMap((warranty): ListedDeadline[] => {
      const { id, notice } = warranty;
      const dueOn = warrantyExpiry(warranty, purchasedOn);
      if (dueOn === undefined) return [];
      const name = warrantyName(warranty);
      return [{ item: 'warranty', id, name, action: 'end', dueOn, ...(notice && { notice }) }];
    }),
    ...holdDays(product).map(({ dividend: { id, month }, day, notice }): ListedDeadline => {
      const name = `${String(month)}月ごろの配当のために持っておく日（目安）`;
      return { item: 'dividend', id, name, action: 'auto', dueOn: day, months: 12, notice };
    }),
    // 返ってきたことを人が記録するまで、過ぎた日のまま残す
    ...(maturity
      ? [{ item: 'maturity', id: 'maturity', name: '満期', action: 'renew', ...maturity } as const]
      : []),
  ];
}

/**
 * 次の期限。自動で続くものは、記録を書き直さず、いつも元の日から数える。1 月 31 日から毎月なら、
 * 2 月 28 日の次は 3 月 31 日になる
 * @returns 自動で続くものなら、今日以後のはじめの日。ほかは `dueOn`
 */
export function nextDueOn(
  { action, dueOn, months }: Pick<Deadline, 'action' | 'dueOn' | 'months'>,
  today: CalendarDate,
): CalendarDate {
  if (action !== 'auto' || !isPeriod(months) || dueOn >= today) return dueOn;
  // 今日と同じ月か、それより前の、いちばん近い回から始める
  let elapsed = Math.floor(calendarMonthsBetween(dueOn, today) / months) * months;
  while (addMonths(dueOn, elapsed) < today) elapsed += months;
  return addMonths(dueOn, elapsed);
}

/** 期限の画面に出すもの。近い順で、同じ日なら名前の順。手放したものと消したものの分は、出さない */
export function shownDeadlines(
  product: AnyProduct,
  today: CalendarDate,
): (ListedDeadline & { readonly daysLeft: number })[] {
  if (product.disposedOn !== undefined || product.deletedAt !== undefined) return [];
  return deadlinesOf(product)
    .map((deadline) => {
      const dueOn = nextDueOn(deadline, today);
      return { ...deadline, dueOn, daysLeft: daysBetween(today, dueOn) };
    })
    .filter((deadline) => {
      if (deadline.action === 'renew') return true;
      return deadline.action === 'auto'
        ? noticeDaysOf(product, deadline).length > 0
        : deadline.daysLeft >= 0;
    })
    .sort((a, b) => a.daysLeft - b.daysLeft || a.name.localeCompare(b.name, 'ja'));
}

/**
 * いちばん近い期限。保証も入れる。更新の手続きがまだのものは、過ぎていても入れる。
 * 手放したものにはない
 */
export function nearestDeadline(product: AnyProduct, today: CalendarDate) {
  if (product.disposedOn !== undefined) return undefined;
  const coming = deadlinesOf(product).flatMap((deadline) => {
    const { name, action } = deadline;
    const dueOn = nextDueOn(deadline, today);
    return action === 'renew' || dueOn >= today ? [{ name, dueOn, action }] : [];
  });
  return coming.reduce<(typeof coming)[number] | undefined>(
    (nearest, deadline) => (nearest && nearest.dueOn <= deadline.dueOn ? nearest : deadline),
    undefined,
  );
}

/** 使える日数だけを、重なりを除いて遠い順に */
export const usableNotice = (notice: readonly number[]): readonly number[] =>
  [...new Set(notice)]
    .filter((days) => Number.isInteger(days) && days >= 0 && days <= MAX_NOTICE_DAYS)
    .sort((a, b) => b - a);

/** 何日前に知らせるか。遠い順。知らせないなら空。保証の名前は見ない。名前を付けただけで、知らせる日が変わらないように */
export function noticeDaysOf(
  product: Pick<AnyProduct, 'kind'>,
  deadline: Pick<Deadline, 'name' | 'action' | 'months' | 'notice'> & {
    readonly item?: ListedDeadline['item'];
  },
): readonly number[] {
  if (deadline.notice) return usableNotice(deadline.notice);
  const kind = kindOf(product);
  if (actionOf(deadline) === 'auto' || kind === 'contract') return [];
  if (kind === 'person') return [365, 180, 90];
  return deadline.item !== 'warranty' && deadline.name.includes('車検')
    ? [180, 90, 30, 7]
    : [90, 30, 7];
}

/** 期限を足すときに、はじめに入れておく長さ (月)。決まっていなければ undefined */
export function initialMonths(kind: Kind, name: string): number | undefined {
  if (name.includes('車検')) return 24;
  if (name.includes('点検') || kind === 'contract') return 12;
  return kind === 'person' ? 60 : undefined;
}

/** 前と次の期限の間の長さ (月)。ぴったりでなければ、近いほう。進んでいなければ undefined */
export function monthsBetween(from: CalendarDate, to: CalendarDate): number | undefined {
  if (to <= from) return undefined;
  const months = calendarMonthsBetween(from, to);
  const distance = (count: number) => Math.abs(daysBetween(addMonths(from, count), to));
  return [months, months - 1, months + 1]
    .filter(isPeriod)
    .sort((a, b) => distance(a) - distance(b))[0];
}
