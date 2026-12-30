import {
  accepts,
  addCareTask,
  type CalendarDate,
  careId,
  careLogOf,
  type CareProblem as RecordProblem,
  type CareRecord,
  type CareTask,
  fillsOf,
  isSameName,
  kindOf,
  type Product,
  removeCareRecord,
  removeCareTask,
  replaceCareRecord,
  replaceCareTask,
  sameToAgent,
  shownCare,
  type Vehicle,
  type VehicleInput,
  withVehicle,
} from '@torisetsu/domain/library';
import { allRead } from './all-read.ts';
import { compact } from './change-items.ts';
import type { AnyProduct } from './records.ts';

// 定期メンテと車両情報 (docs/care.md の「エージェント」)。返す項目は 1 つずつ選ぶ。
// 形と長さは、もう確かめてある

/** 1 度に返す、やった記録の数 */
const SHOWN_RECORDS = 20;

export const holdsCare = (product: AnyProduct): boolean => accepts(kindOf(product), 'care');

export const shownTask = ({ id, name, every, unit, distance }: CareTask) => ({
  ...{ id, name, every, unit, distance },
});

export const shownCareRecord = ({ id, taskId, on, price, shop, odometer, note }: CareRecord) => ({
  id,
  taskId,
  on,
  price,
  shop,
  odometer,
  note,
});

export const shownVehicle = (vehicle: { readonly [Name in keyof Vehicle]: unknown }) => {
  const { firstRegistered, grade, color, odometer, fuel, tank } = vehicle;
  const { tire, oil, oilQuantity, battery, wiper } = vehicle;
  return {
    ...{ firstRegistered, grade, color, odometer, fuel, tank },
    ...{ tire, oil, oilQuantity, battery, wiper },
  };
};

/**
 * 目安の計算に使う、やることと記録と給油の数。上限 (12 と 30 と 30) を超えた記録も読めるので、共有の相手が何百個も
 * 入れると、目安の計算が 1 回の CPU の枠を超えてしまう
 */
export const MOST_COUNTED = 60;

function careOutlooks(product: AnyProduct, today: CalendarDate) {
  const { care = [], careLog = [], fuel = [] } = product;
  if ([care, careLog, fuel].every(({ length }) => length <= MOST_COUNTED)) {
    return shownCare(product, today);
  }
  const counted = {
    care: care.slice(0, MOST_COUNTED),
    careLog: careLogOf(product).slice(-MOST_COUNTED),
    fuel: fillsOf(product).slice(-MOST_COUNTED),
  };
  return shownCare({ ...product, ...counted }, today);
}

/** 一覧に出す、そろそろやること。近い順。1 つもなければ undefined */
export function careSoonOf(product: AnyProduct, today: CalendarDate) {
  if (!product.care) return undefined;
  const soon = careOutlooks(product, today).flatMap(({ task: { id, name }, outlook }) =>
    outlook.status === 'soon' ? [{ id, name, dueOn: outlook.dueOn }] : [],
  );
  return soon.length > 0 ? soon : undefined;
}

/** やることと、その目安。手放したものには、目安が付かない */
export function tasksOf(product: AnyProduct, today: CalendarDate) {
  const outlooks = new Map(
    careOutlooks(product, today).map(({ task, outlook }) => [task, outlook]),
  );
  return product.care?.map((task) => ({ ...shownTask(task), outlook: outlooks.get(task) }));
}

export function careOf(product: AnyProduct, today: CalendarDate) {
  if (!holdsCare(product)) return {};
  const { careLog, vehicle } = product;
  return {
    care: tasksOf(product, today),
    careLog: careLog && careLogOf(product).reverse().slice(0, SHOWN_RECORDS).map(shownCareRecord),
    vehicle: vehicle && accepts(kindOf(product), 'vehicle') ? shownVehicle(vehicle) : undefined,
  };
}

/** 間隔。`every` と `unit` は、いつも一緒 */
export interface CareIntervalToAdd {
  readonly every?: number | undefined;
  readonly unit?: string | undefined;
  /** 車だけ */
  readonly distance?: number | undefined;
}
type TaskToAdd = CareIntervalToAdd & { readonly name: string };

export interface CareToAdd {
  readonly care?: readonly TaskToAdd[] | undefined;
  readonly vehicle?: { readonly [Name in keyof Vehicle]?: Vehicle[Name] | undefined } | undefined;
}

/** 新しい登録に入れるもの。大きさは、書く前に確かめる */
export function newCare({ care = [], vehicle = {}, ...rest }: CareToAdd) {
  allRead(rest);
  const known = compact(shownVehicle(vehicle));
  return {
    care: care.length > 0 ? care.map(newTask) : undefined,
    vehicle: Object.keys(known).length > 0 ? known : undefined,
  };
}

function newTask({ name, every, unit, distance, ...rest }: TaskToAdd) {
  allRead(rest);
  return { id: newCareId(), name, every, unit, distance };
}

export const newCareId = (): string => careId(crypto.randomUUID());

type Nullable<T> = { readonly [Name in keyof T]?: T[Name] | null | undefined };

/** 渡さなかった項目は変えない。null は「空にする」 */
export interface CareChanges {
  /** `id` があれば直し、なければ足す */
  readonly care?:
    | readonly (Nullable<CareIntervalToAdd> & {
        readonly id?: string | undefined;
        readonly name?: string | undefined;
      })[]
    | undefined;
  /** 直すだけ。足すのは `recordCare` */
  readonly careLog?:
    | readonly (Nullable<Pick<CareRecord, 'price' | 'shop' | 'odometer' | 'note'>> & {
        readonly id: string;
        readonly taskId?: string | undefined;
        readonly on?: string | undefined;
      })[]
    | undefined;
  readonly vehicle?: Nullable<Vehicle> | null | undefined;
  readonly removeCareIds?: readonly string[] | undefined;
  readonly removeCareLogIds?: readonly string[] | undefined;
}
type TaskChange = NonNullable<CareChanges['care']>[number];
type RecordChange = NonNullable<CareChanges['careLog']>[number];

export type CareProblem =
  | 'unknown-item'
  | 'future-date'
  | 'invalid-care'
  | 'too-many-care'
  /** 同じ名前のやることが、もうある。2 つあると、名前で記録できなくなる */
  | 'same-care'
  | 'too-old'
  | 'too-large';

export const CARE_PROBLEMS = {
  invalid: 'invalid-care',
  changed: 'unknown-item',
  'too-many': 'too-many-care',
  'too-old': 'too-old',
  'too-large': 'too-large',
} as const satisfies Record<RecordProblem, CareProblem>;

/** 空にするか、消す。もう空かどうかは見ない */
export const isEmptyingCare = ({
  care = [],
  careLog = [],
  vehicle,
  removeCareIds = [],
  removeCareLogIds = [],
}: CareChanges): boolean =>
  removeCareIds.length + removeCareLogIds.length > 0 ||
  vehicle === null ||
  [...care, ...careLog, vehicle ?? {}].some((change) => Object.values(change).includes(null));

/**
 * 消す・記録・やること・車両情報の順に重ねる。1 つごとに大きさを確かめるので、記録を短くした後に足す。
 * 人が確かめたことにはしないので、印は変えない
 */
export function applyCare(
  product: Product,
  change: CareChanges,
  today: CalendarDate,
): Product | CareProblem {
  const { care = [], careLog = [], vehicle, ...removals } = change;
  const { removeCareIds = [], removeCareLogIds = [], ...rest } = removals;
  allRead(rest);
  const { agent, editedAt } = product;
  let after = product;
  for (const id of removeCareIds) after = removeCareTask(after, id, editedAt);
  for (const id of removeCareLogIds) after = removeCareRecord(after, id, editedAt);
  const steps = [
    ...careLog.map((change) => (now: Product) => changedRecord(now, change, today)),
    ...care.map((change) => (now: Product) => changedTask(now, change)),
    (now: Product) => changedVehicle(now, vehicle),
  ];
  for (const step of steps) {
    const next = step(after);
    if (typeof next === 'string') return next;
    after = next;
  }
  return agent ? { ...after, agent } : after;
}

function changedTask(product: Product, change: TaskChange): Product | CareProblem {
  const { care = [], editedAt } = product;
  const { id, name, every, unit, distance, ...rest } = change;
  allRead(rest);
  const twin = care.find((task) => task.id !== id && name && isSameName(task.name, name));
  if (id === undefined) {
    const interval = { every: every ?? undefined, unit: unit ?? undefined };
    const task = { name: name ?? '', ...interval, distance: distance ?? undefined };
    // 応答が届かずに送り直されたもの
    if (twin && twin.every === task.every && twin.unit === task.unit) {
      if (twin.distance === task.distance) return product;
    }
    if (twin) return 'same-care';
    return problemOr(addCareTask(product, { id: newCareId(), ...task }, editedAt));
  }
  const found = care.find((task) => task.id === id);
  if (!found) return 'unknown-item';
  if (twin && !isSameName(found.name, name ?? found.name)) return 'same-care';
  const input = {
    id,
    name: sameToAgent(name, found.name) ?? found.name,
    every: changed(every, found.every),
    unit: changed(unit, found.unit),
    distance: changed(distance, found.distance),
    // 知らせる時期は、アプリだけで変える
    notice: found.notice,
  };
  return problemOr(replaceCareTask(product, input, editedAt));
}

function changedRecord(
  product: Product,
  change: RecordChange,
  today: CalendarDate,
): Product | CareProblem {
  const { id: recordId, taskId, on, price, shop, odometer, note, ...rest } = change;
  allRead(rest);
  const found = product.careLog?.find(({ id }) => id === recordId);
  if (!found) return 'unknown-item';
  if (on !== undefined && on > today && on !== found.on) return 'future-date';
  const input = {
    id: found.id,
    taskId: taskId ?? found.taskId,
    on: (on ?? found.on) as CalendarDate,
    price: changed(price, found.price),
    shop: changed(shop, found.shop),
    odometer: changed(odometer, found.odometer),
    note: changed(note, found.note),
  };
  return problemOr(replaceCareRecord(product, input, product.editedAt));
}

function changedVehicle(product: Product, change: CareChanges['vehicle']): Product | CareProblem {
  if (change === undefined) return product;
  if (!accepts(kindOf(product), 'vehicle')) {
    // 空にすることだけが、ここまで来る。合わない項目が前から入っていても、消せるようにする
    return change ? product : (compact({ ...product, vehicle: undefined }) as Product);
  }
  const before = shownVehicle(product.vehicle ?? {});
  const entries = Object.entries(before).map(([name, value]) => [
    name,
    change ? changed(change[name as keyof Vehicle], value) : undefined,
  ]);
  const input = Object.fromEntries(entries) as VehicleInput;
  return problemOr(withVehicle(product, input, product.editedAt));
}

/** 渡されなければ、いまの値のまま。null なら、なくす */
export const changed = <Value>(
  given: Value | null | undefined,
  current: Value,
): Value | undefined =>
  given === undefined ? current : (sameToAgent(given, current) ?? undefined);

const problemOr = (result: Product | RecordProblem): Product | CareProblem =>
  typeof result === 'string' ? CARE_PROBLEMS[result] : result;
