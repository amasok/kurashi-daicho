import {
  accepts,
  type CalendarDate,
  CARE_EXAMPLES,
  type CareOutlook,
  type CareRecord,
  type CareRecordInput,
  type CareTask,
  type CareTaskInput,
  type CareUnit,
  careInterval,
  careLogOf,
  careNoticeDaysOf,
  isKnownCareUnit,
  kindOf,
  MAX_CARE_DISTANCE,
  MAX_CARE_EVERY,
  MAX_CARE_NAME_LENGTH,
  MAX_ODOMETER,
  MAX_PURCHASE_NOTE_LENGTH,
  MAX_SHOP_LENGTH,
  type NewerProduct,
  odometerMismatch,
  type OdometerReading,
  oneLine,
  parseCalendarDate,
  type Product,
} from '@torisetsu/domain/library';
import { parsePrice } from './price.ts';

// 定期メンテの、やることと、やった記録の入力 (docs/care.md)

type AnyProduct = Product | NewerProduct;

export const hasCare = (product: Pick<AnyProduct, 'kind'>): boolean =>
  accepts(kindOf(product), 'care');
/** 走行距離を入れるもの */
export const hasOdometer = (product: Pick<AnyProduct, 'kind'>): boolean =>
  accepts(kindOf(product), 'vehicle');

/** 後ろに付けてよい単位。欄と違う単位を捨てると、「2 週」が 2 か月になる */
const COUNT_UNITS = {
  km: /(?:km|キロ)$/,
  week: /週間?$/,
  month: /[かヵヶカケ]月$/,
} as const;

/** 全角の数字と、3 桁ごとのカンマと、後ろの単位も読む。数でないものと、範囲を外れたものは undefined */
export function parseCount(
  text: string,
  max: number,
  unit: keyof typeof COUNT_UNITS = 'km',
): number | undefined {
  const [, digits] =
    /^(\d+|\d{1,3}(?:,\d{3})+)$/.exec(
      text.normalize('NFKC').trim().toLowerCase().replace(COUNT_UNITS[unit], '').trimEnd(),
    ) ?? [];
  const count = Number(digits?.replaceAll(',', ''));
  return count <= max ? count : undefined;
}

export const textOf = (value: number | string | undefined): string =>
  value === undefined ? '' : String(value);

/** 直していなければ、前の値をそのまま返す。範囲を外れた値も、ほかの欄を直しただけでは断らない */
const isKept = (text: string, before: number | undefined): boolean =>
  before !== undefined && text === textOf(before);

/** やることの入力 */
export interface CareTaskFields {
  readonly name: string;
  readonly every: string;
  readonly unit: string;
  readonly distance: string;
  /** undefined なら、初めの値に任せる */
  readonly notice: readonly number[] | undefined;
  /** 前にやった日。足すときだけ聞く */
  readonly lastOn: string;
}

export const careTaskFields = (task?: CareTask): CareTaskFields => ({
  name: task?.name ?? '',
  every: textOf(task?.every),
  unit: task?.unit ?? 'month',
  distance: textOf(task?.distance),
  notice: task?.notice,
  lastOn: '',
});

/** まだ入れていない候補。選ぶと、名前と間隔が入る */
export function careExamples(product: AnyProduct): readonly CareTask[] {
  const kind = kindOf(product);
  if (kind !== 'car' && kind !== 'home') return [];
  const names = new Set((product.care ?? []).map(({ name }) => name));
  return CARE_EXAMPLES[kind]
    .filter(({ name }) => !names.has(name))
    .map((example) => ({ id: example.name, ...example }));
}

/**
 * 決まりに合わない、はじめの欄
 * @param seen 直す前のもの。足すときは渡さない。前から入っている値は、断らずに残す
 */
export function careTaskMistake(
  input: CareTaskFields,
  today: CalendarDate,
  seen?: CareTask,
): 'name' | 'every' | 'distance' | 'lastOn' | null {
  const name = input.name.trim();
  if (name === '' || (name.length > MAX_CARE_NAME_LENGTH && name !== seen?.name.trim())) {
    return 'name';
  }
  const { date, distance } = careInterval(intervalOf(input, seen));
  if (input.every.trim() !== '' && !date && !isIntervalKept(input, seen)) return 'every';
  if (
    input.distance.trim() !== '' &&
    distance === undefined &&
    !isKept(input.distance, seen?.distance)
  ) {
    return 'distance';
  }
  const lastOn = parseCalendarDate(input.lastOn);
  return input.lastOn === '' || (lastOn && lastOn <= today) ? null : 'lastOn';
}

const isIntervalKept = ({ every, unit }: CareTaskFields, seen: CareTask | undefined): boolean =>
  seen !== undefined && every === textOf(seen.every) && unit === (seen.unit ?? 'month');

function intervalOf(
  input: CareTaskFields,
  seen: CareTask | undefined,
): Pick<CareTask, 'every' | 'unit' | 'distance'> {
  const every = isIntervalKept(input, seen)
    ? seen?.every
    : isKnownCareUnit(input.unit)
      ? parseCount(input.every, MAX_CARE_EVERY[input.unit], input.unit)
      : undefined;
  const unit = isIntervalKept(input, seen) ? seen?.unit : input.unit;
  const distance = isKept(input.distance, seen?.distance)
    ? seen?.distance
    : parseCount(input.distance, MAX_CARE_DISTANCE);
  return {
    ...(every !== undefined && { every }),
    ...((every !== undefined || isIntervalKept(input, seen)) && unit !== undefined && { unit }),
    ...(distance !== undefined && { distance }),
  };
}

/** 入れた間隔から、いま知らせる日。間隔がなければ、知らせるものがないので undefined */
export function careNoticeOf(
  input: CareTaskFields,
  seen?: CareTask,
): readonly number[] | undefined {
  const interval = intervalOf(input, seen);
  const { date, distance } = careInterval(interval);
  if (!date && distance === undefined) return undefined;
  return input.notice ?? careNoticeDaysOf({ id: '', name: '', ...interval });
}

/** @returns 決まりに合わなければ null */
export function toCareTask(
  id: string,
  input: CareTaskFields,
  today: CalendarDate,
  seen?: CareTask,
): CareTaskInput | null {
  if (careTaskMistake(input, today, seen) !== null) return null;
  const task = { id, name: input.name.trim(), ...intervalOf(input, seen) };
  return { ...task, notice: noticeToKeep(task, input.notice) };
}

/** 初めの値と同じなら、記録に入れない。後で間隔を直したときに、初めの値も付いてくるように */
function noticeToKeep(
  task: CareTask,
  chosen: readonly number[] | undefined,
): readonly number[] | undefined {
  const initial = careNoticeDaysOf(task);
  return chosen?.length === initial.length && chosen.every((day) => initial.includes(day))
    ? undefined
    : chosen;
}

/** やった記録の入力 */
export interface CareRecordFields {
  readonly on: string;
  readonly price: string;
  readonly odometer: string;
  readonly shop: string;
  readonly note: string;
}

/** 今日までに、最後にやった記録 */
export const lastCare = (
  product: AnyProduct,
  taskId: string,
  today: CalendarDate,
): CareRecord | undefined =>
  careLogOf(product, taskId)
    .filter(({ on }) => on <= today)
    .at(-1);

/** 「やった」を開いたときに入れておくもの。金額は前回の額 */
export function doneFields(
  product: AnyProduct,
  taskId: string,
  today: CalendarDate,
): CareRecordFields {
  // ほかの経路で入った、決まりを外れた額は、入れておくと断られるので空にする
  const price = textOf(lastCare(product, taskId, today)?.price);
  return {
    ...{ on: today, odometer: '', shop: '', note: '' },
    price: parsePrice(price) === undefined ? '' : price,
  };
}

export const careRecordFields = (record: CareRecord): CareRecordFields => ({
  on: record.on,
  price: textOf(record.price),
  odometer: textOf(record.odometer),
  shop: record.shop ?? '',
  note: record.note ?? '',
});

const odometerOf = (input: CareRecordFields, seen: CareRecord | undefined): number | undefined =>
  isKept(input.odometer, seen?.odometer)
    ? seen?.odometer
    : parseCount(input.odometer, MAX_ODOMETER);

const priceOf = (input: CareRecordFields, seen: CareRecord | undefined): number | undefined =>
  isKept(input.price, seen?.price) ? seen?.price : parsePrice(input.price);

/**
 * 決まりに合わない、はじめの欄。日のほかは、空でよい
 * @param seen 直す前の記録。足すときは渡さない。前から入っている値は、断らずに残す
 */
export function careRecordMistake(
  input: CareRecordFields,
  today: CalendarDate,
  seen?: CareRecord,
): keyof CareRecordFields | null {
  const on = parseCalendarDate(input.on);
  if (!on || (on > today && on !== seen?.on)) return 'on';
  if (input.price.trim() !== '' && priceOf(input, seen) === undefined) return 'price';
  if (input.odometer.trim() !== '' && odometerOf(input, seen) === undefined) return 'odometer';
  const isLong = (text: string, length: number, before = '') =>
    text.trim().length > length && text.trim() !== before.trim();
  if (isLong(input.shop, MAX_SHOP_LENGTH, seen?.shop)) return 'shop';
  return isLong(input.note, MAX_PURCHASE_NOTE_LENGTH, seen?.note) ? 'note' : null;
}

/** @returns 決まりに合わなければ null */
export function toCareRecord(
  { id, taskId }: Pick<CareRecord, 'id' | 'taskId'>,
  input: CareRecordFields,
  today: CalendarDate,
  seen?: CareRecord,
): CareRecordInput | null {
  const on = parseCalendarDate(input.on);
  if (!on || careRecordMistake(input, today, seen) !== null) return null;
  return {
    ...{ id, taskId, on, price: priceOf(input, seen), odometer: odometerOf(input, seen) },
    ...{ shop: input.shop.trim(), note: input.note.trim() },
  };
}

/** 入れようとしている走行距離と、つじつまの合わない記録。直していなければ、確かめない */
export function careMismatch(
  product: AnyProduct,
  input: CareRecordFields,
  seen?: CareRecord,
): OdometerReading | undefined {
  const [on, odometer] = [parseCalendarDate(input.on), odometerOf(input, seen)];
  if (!on || odometer === undefined) return undefined;
  if (seen && on === seen.on && odometer === seen.odometer) return undefined;
  return odometerMismatch(product, { on, odometer, id: seen?.id });
}

/** 「やった」を押す人に見せていたもの。変わっていたら、2 回目として足さずに断る */
export interface SeenCare {
  readonly task: CareTask;
  readonly records: readonly CareRecord[];
}

export function seenCare(
  product: Pick<AnyProduct, 'care' | 'careLog'>,
  taskId: string,
): SeenCare | undefined {
  const task = product.care?.find(({ id }) => id === taskId);
  return task && { task, records: careLogOf(product, taskId) };
}

/** 記録のやることの名前。ほかの端末で消えていたら、名前は分からない */
export function careNameOf({ care = [] }: Pick<AnyProduct, 'care'>, taskId: string): string {
  const name = care.find(({ id }) => id === taskId)?.name;
  return name === undefined ? '消したやること' : oneLine(name);
}

const UNITS: Readonly<Record<CareUnit, string>> = { week: '週', month: 'か月' };

/** 記録の単位は、ほかの端末かエージェントが入れた、どんな文字列でもありうる */
const unitText = (unit = ''): string =>
  isKnownCareUnit(unit) ? UNITS[unit] : '（分からない単位）';

export const distanceText = (distance: number): string => `${distance.toLocaleString('ja-JP')} km`;

/** 「6 か月ごと」「5,000 km ごと」 */
export const intervalTexts = ({ every, unit, distance }: CareTask): string[] => [
  ...(every === undefined ? [] : [`${String(every)} ${unitText(unit)}ごと`]),
  ...(distance === undefined ? [] : [`${distanceText(distance)} ごと`]),
];

/** 目安の日がないときに、代わりに出す文 */
export const NO_OUTLOOK: Record<Exclude<CareOutlook['status'], 'soon' | 'later'>, string> = {
  unrecorded: '1 回記録すると、目安が出ます',
  'unknown-pace': '走行距離の記録が増えると、目安が出ます',
  unscheduled: '目安なし（間隔を決めていません）',
};
