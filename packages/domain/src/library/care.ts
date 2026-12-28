import { markItemChecked } from './agent-mark.ts';
import { addDays, addMonths, type CalendarDate, daysBetween } from './calendar-date.ts';
import { careInterval } from './care-interval.ts';
import { careWithin } from './care-limit.ts';
import { usableNotice } from './deadlines.ts';
import { without } from './entries.ts';
import { isPrice, recentSpending, soonLead, type Spending, withinDays } from './estimate.ts';
import { itemKey } from './items.ts';
import { accepts, kindOf } from './kinds.ts';
import { oneLine } from './links.ts';
import { dailyDistance, isOdometer, type OdometerReading, steadyReadings } from './odometer.ts';
import {
  type CareRecord,
  type CareTask,
  MAX_CARE_NAME_LENGTH,
  MAX_CARE_TASKS,
  MAX_PURCHASE_NOTE_LENGTH,
  MAX_SHOP_LENGTH,
  type NewerProduct,
  type Product,
} from './product.ts';
import { fits, sized } from './record-input.ts';

// 定期メンテの、やることと、やった記録と、そこから求める目安 (docs/care.md)

type AnyProduct = Product | NewerProduct;

/** 初めから知らせるのは、間隔がこれ以上のもの。短いものは、知らせが多くなりすぎる */
const NOTICE_FROM = { week: 26, month: 6 } as const;
/** 初めから知らせるときの、何日前か */
const INITIAL_NOTICE: readonly number[] = [7];

/**
 * やることと、やった記録の ID。記録の大きさに収めるために短くする。1 つの記録の中で重ならなければよい
 * @param uuid `crypto.randomUUID()`。最後の 12 文字 (48 ビット) は、すべて乱数
 */
export const careId = (uuid: string): string => uuid.slice(-12);

/** やった記録。古い順で、同じ日なら並びの順。範囲を外れた値も、そのまま返す */
export const careLogOf = (
  { careLog = [] }: Pick<AnyProduct, 'careLog'>,
  taskId?: string,
): CareRecord[] =>
  careLog
    .filter((record) => taskId === undefined || record.taskId === taskId)
    .sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));

type InputOf<T> = Pick<T, Extract<keyof T, 'id' | 'name' | 'taskId' | 'on'>> & {
  readonly [Name in Exclude<keyof T, 'id' | 'name' | 'taskId' | 'on'>]?: T[Name] | undefined;
};
/** 画面と道具で入れるもの。まだ確かめていない。直すときに省いた項目は、なくす */
export type CareTaskInput = InputOf<CareTask>;
export type CareRecordInput = InputOf<CareRecord>;

export type CareProblem =
  /** 種類か、値の決まりに合わない */
  | 'invalid'
  /** 足す ID がもうあるか、直す記録か、やることがない */
  | 'changed'
  /** やることの数の上限 */
  | 'too-many'
  /** やった記録がいっぱいで、足しても、すぐに外れる古い日付 */
  | 'too-old'
  /** 記録の大きさの上限を超える */
  | 'too-large';

export function addCareTask(
  product: Product,
  input: CareTaskInput,
  now: number,
): Product | CareProblem {
  const { care = [] } = product;
  if (!accepts(kindOf(product), 'care')) return 'invalid';
  if (care.some(({ id }) => id === input.id)) return 'changed';
  if (care.length >= MAX_CARE_TASKS) return 'too-many';
  const task = toTask(product, input, undefined);
  return task ? sized(product, withList(product, 'care', [...care, task], now)) : 'invalid';
}

/** やることを直す。やった記録は変えない。知らない項目は残す */
export function replaceCareTask(
  product: Product,
  input: CareTaskInput,
  now: number,
): Product | CareProblem {
  const { care = [] } = product;
  const found = care.find(({ id }) => id === input.id);
  if (!found) return 'changed';
  const task = toTask(product, input, found);
  if (!task) return 'invalid';
  const replaced = { ...without(found, ['every', 'unit', 'distance', 'notice']), ...task };
  return sized(
    product,
    withList(
      markItemChecked(product, itemKey('care', input.id)),
      'care',
      care.map((each) => (each === found ? replaced : each)),
      now,
    ),
  );
}

/** やることと、そのやった記録を消す。記録を残して止めるなら、間隔をなくす */
export function removeCareTask(product: Product, id: string, now: number): Product {
  const { care = [], careLog = [] } = product;
  const gone = careLog.filter(({ taskId }) => taskId === id);
  const marked = gone.reduce(
    (each, record) => markItemChecked(each, itemKey('careLog', record.id)),
    markItemChecked(product, itemKey('care', id)),
  );
  return withList(
    withList(
      marked,
      'care',
      care.filter((task) => task.id !== id),
      now,
    ),
    'careLog',
    careLog.filter((record) => !gone.includes(record)),
    now,
  );
}

/** 「やった」。上限を超えるなら、いちばん多いやることの、古いものを外す */
export function addCareRecord(
  product: Product,
  input: CareRecordInput,
  now: number,
): Product | CareProblem {
  const { careLog = [] } = product;
  if (!accepts(kindOf(product), 'care')) return 'invalid';
  if (careLog.some(({ id }) => id === input.id)) return 'changed';
  if (!hasTask(product, input.taskId)) return 'changed';
  const record = toRecord(product, input, undefined);
  if (!record) return 'invalid';
  const kept = careWithin([...careLog, record], product);
  if (!kept.includes(record)) return 'too-old';
  const marked = careLog
    .filter((each) => !kept.includes(each))
    .reduce((each, { id }) => markItemChecked(each, itemKey('careLog', id)), product);
  return sized(product, withList(marked, 'careLog', kept, now));
}

/** やった記録を直す。知らない項目は残す */
export function replaceCareRecord(
  product: Product,
  input: CareRecordInput,
  now: number,
): Product | CareProblem {
  const { careLog = [] } = product;
  const found = careLog.find(({ id }) => id === input.id);
  if (!found) return 'changed';
  if (input.taskId !== found.taskId && !hasTask(product, input.taskId)) return 'changed';
  const record = toRecord(product, input, found);
  if (!record) return 'invalid';
  const replaced = { ...without(found, ['price', 'shop', 'odometer', 'note']), ...record };
  return sized(
    product,
    withList(
      markItemChecked(product, itemKey('careLog', input.id)),
      'careLog',
      careLog.map((each) => (each === found ? replaced : each)),
      now,
    ),
  );
}

export const removeCareRecord = (product: Product, id: string, now: number): Product =>
  withList(
    markItemChecked(product, itemKey('careLog', id)),
    'careLog',
    (product.careLog ?? []).filter((record) => record.id !== id),
    now,
  );

const hasTask = ({ care = [] }: Product, taskId: string): boolean =>
  care.some(({ id }) => id === taskId);

/** @returns 決まりに合わなければ undefined。前から入っている値は、範囲を外れていても断らない */
function toTask(
  product: Product,
  input: CareTaskInput,
  found: CareTask | undefined,
): CareTask | undefined {
  const { id, every, unit, distance } = input;
  const name = oneLine(input.name).trim();
  const interval = careInterval({
    ...(every !== undefined && { every }),
    ...(unit !== undefined && { unit }),
    ...(distance !== undefined && { distance }),
  });
  const isKeptDate = found && every === found.every && unit === found.unit;
  const isKeptDistance = found && distance === found.distance;
  if (
    name === '' ||
    !fits(name, MAX_CARE_NAME_LENGTH, found?.name) ||
    !(interval.date || (every === undefined && unit === undefined) || isKeptDate) ||
    !(distance === undefined || (interval.distance && holdsOdometer(product)) || isKeptDistance)
  ) {
    return undefined;
  }
  return {
    id,
    name,
    ...(every !== undefined && { every }),
    ...(unit !== undefined && { unit }),
    ...(distance !== undefined && { distance }),
    ...(input.notice && { notice: usableNotice(input.notice) }),
  };
}

/** @returns 決まりに合わなければ undefined。前から入っている値は、範囲を外れていても断らない */
function toRecord(
  product: Product,
  input: CareRecordInput,
  found: CareRecord | undefined,
): CareRecord | undefined {
  const { id, taskId, on, price, odometer } = input;
  const [shop, note] = [oneLine(input.shop ?? '').trim(), (input.note ?? '').trim()];
  const isKept = (name: 'price' | 'odometer') => found && input[name] === found[name];
  if (
    !(price === undefined || isPrice(price) || isKept('price')) ||
    !(
      odometer === undefined ||
      (isOdometer(odometer) && holdsOdometer(product)) ||
      isKept('odometer')
    ) ||
    !fits(shop, MAX_SHOP_LENGTH, found?.shop) ||
    !fits(note, MAX_PURCHASE_NOTE_LENGTH, found?.note)
  ) {
    return undefined;
  }
  return {
    ...{ id, taskId, on },
    ...(price !== undefined && { price }),
    ...(shop && { shop }),
    ...(odometer !== undefined && { odometer }),
    ...(note && { note }),
  };
}

const holdsOdometer = (product: AnyProduct): boolean => accepts(kindOf(product), 'vehicle');

/** 1 つもなくなったら、項目ごと外す */
const withList = (
  product: Product,
  item: 'care' | 'careLog',
  list: readonly object[],
  editedAt: number,
): Product => ({
  ...without(product, [item]),
  ...(list.length > 0 && { [item]: list }),
  editedAt,
});

/** 次にやる目安 */
export type CareOutlook =
  /** 間隔がない。記録を残すだけで、目安は出さない */
  | { readonly status: 'unscheduled'; readonly lastOn: CalendarDate | undefined }
  /** まだ 1 度もやっていない。いつから数えるかが分からないので、目安を出さない */
  | { readonly status: 'unrecorded' }
  /** 距離だけの間隔で、走り方が分からない */
  | { readonly status: 'unknown-pace'; readonly lastOn: CalendarDate }
  | {
      /** 過ぎても `soon` のまま残る */
      readonly status: 'later' | 'soon';
      readonly dueOn: CalendarDate;
      /** 目安の日まで。過ぎていれば負の数 */
      readonly daysLeft: number;
      /** 日付と距離の、早かったほう。同じ日なら日付 */
      readonly by: 'date' | 'distance';
      readonly lastOn: CalendarDate;
    };

/** @returns 車と家でないか、手放したか、消していれば undefined */
export const careOutlook = (
  product: AnyProduct,
  task: CareTask,
  today: CalendarDate,
): CareOutlook | undefined =>
  isCaredFor(product) ? outlookOf(product, task, drivingOf(product, today), today) : undefined;

/** やることと、その目安。目安の近い順で、目安のないものは後ろに、並びの順 */
export function shownCare(
  product: AnyProduct,
  today: CalendarDate,
): { readonly task: CareTask; readonly outlook: CareOutlook }[] {
  if (!isCaredFor(product)) return [];
  const driving = drivingOf(product, today);
  const dueOf = (outlook: CareOutlook) => ('dueOn' in outlook ? outlook.daysLeft : Infinity);
  return (product.care ?? [])
    .map((task) => ({ task, outlook: outlookOf(product, task, driving, today) }))
    .sort(({ outlook: a }, { outlook: b }) => (dueOf(a) === dueOf(b) ? 0 : dueOf(a) - dueOf(b)));
}

const isCaredFor = (product: AnyProduct): boolean =>
  accepts(kindOf(product), 'care') &&
  product.disposedOn === undefined &&
  product.deletedAt === undefined;

/** 走り方。どのやることにも同じなので、1 度だけ求める */
interface Driving {
  readonly readings: readonly OdometerReading[];
  /** 最近の、1 日に走る距離 (km)。分からなければ undefined */
  readonly perDay: number | undefined;
}

function drivingOf(product: AnyProduct, today: CalendarDate): Driving {
  const readings = steadyReadings(product, today);
  return { readings, perDay: dailyDistance(readings) };
}

function outlookOf(
  product: AnyProduct,
  task: CareTask,
  driving: Driving,
  today: CalendarDate,
): CareOutlook {
  // 先の日付は、まだやっていないものとして、計算に入れない
  const done = careLogOf(product, task.id).filter(({ on }) => on <= today);
  const lastOn = done.at(-1)?.on;
  const { date, distance: given } = careInterval(task);
  const distance = holdsOdometer(product) ? given : undefined;
  if (!date && distance === undefined) return { status: 'unscheduled', lastOn };
  if (lastOn === undefined) return { status: 'unrecorded' };

  const byDate =
    date &&
    (date.unit === 'week' ? addDays(lastOn, date.every * 7) : addMonths(lastOn, date.every));
  const last = done.filter(({ on }) => on === lastOn);
  const byDistance = distance && reachedOn(driving, last, lastOn, distance);
  const isByDate = byDate !== undefined && (!byDistance || byDate <= byDistance);
  const dueOn = isByDate ? byDate : byDistance;
  if (!dueOn) return { status: 'unknown-pace', lastOn };
  const daysLeft = daysBetween(today, dueOn);
  const status = daysLeft <= soonLead(daysBetween(lastOn, dueOn)) ? 'soon' : 'later';
  return { status, dueOn, daysLeft, by: isByDate ? 'date' : 'distance', lastOn };
}

/**
 * 最後にやってから、distance km 走る日。もう走っていれば、それが分かる、はじめの記録の日
 * @param last 最後にやった日の記録
 * @returns 走り方が分からなければ undefined
 */
function reachedOn(
  { readings, perDay }: Driving,
  last: readonly CareRecord[],
  lastOn: CalendarDate,
  distance: number,
): CalendarDate | undefined {
  const from = readings.findLast(
    ({ on, odometer }) => on === lastOn && last.some((record) => record.odometer === odometer),
  );
  const newest = readings.at(-1);
  // 割り算の小さなずれで、ちょうどの日が 1 日早くならないようにする
  const after = (days: number) => addDays(lastOn, withinDays(Math.floor(Number(days.toFixed(6)))));
  if (!from || !newest) {
    // やったときの距離が分からない。最近の走り方のまま、走り続けたとみなす
    return perDay === undefined ? undefined : after(distance / perDay);
  }
  const target = from.odometer + distance;
  const reached = readings.find(({ odometer }) => odometer >= target);
  if (reached) return after(daysBetween(lastOn, reached.on));
  if (perDay === undefined) return undefined;
  return after(daysBetween(lastOn, newest.on) + (target - newest.odometer) / perDay);
}

/** 何日前に知らせるか。遠い順。初めは、6 か月より短い間隔のものは知らせない */
export function careNoticeDaysOf(task: CareTask): readonly number[] {
  if (task.notice) return usableNotice(task.notice);
  const { date, distance } = careInterval(task);
  const isLong = date ? date.every >= NOTICE_FROM[date.unit] : distance !== undefined;
  return isLong ? INITIAL_NOTICE : [];
}

/** やることの名前、目安の日と、何日前に知らせるか。知らせる日の計算 (`reminder/days.ts`) が使う */
export const careNotices = (
  product: AnyProduct,
  today: CalendarDate,
): {
  readonly name: string;
  readonly dueOn: CalendarDate;
  readonly notice: readonly number[];
}[] =>
  shownCare(product, today).flatMap(({ task, outlook }) =>
    'dueOn' in outlook
      ? [{ name: task.name, dueOn: outlook.dueOn, notice: careNoticeDaysOf(task) }]
      : [],
  );

/**
 * 車と家のメンテに払った額の、月の平均。毎月・1 年の合計には足さない。払った額なので、手放したものの分も入れ、
 * 消したものの分は入れない
 * @returns 金額のある記録が 1 つもなければ undefined
 */
export const careSpending = (
  products: readonly AnyProduct[],
  today: CalendarDate,
): Spending | undefined =>
  recentSpending(
    products
      .filter((product) => product.deletedAt === undefined && accepts(kindOf(product), 'care'))
      .flatMap(({ careLog = [] }) => careLog)
      .flatMap(({ on, price }) => (on <= today && isPrice(price) ? [{ on, price }] : [])),
    today,
  );
