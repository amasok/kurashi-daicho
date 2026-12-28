import {
  type CalendarDate,
  FUEL_NAMES,
  isKnownFuel,
  MAX_LITERS,
  MAX_ODOMETER,
  MAX_VEHICLE_TEXT_LENGTH,
  type NewerProduct,
  odometerMismatch,
  type OdometerReading,
  oneLine,
  parseCalendarDate,
  type Product,
  steadyReadings,
  type Vehicle,
  type VehicleInput,
  type VehicleNumbers,
  type VehicleNumbersInput,
} from '@torisetsu/domain/library';
import { distanceText, parseCount, textOf } from './care-input.ts';

// 車両情報と、ナンバーと車台番号の入力 (docs/care.md)

type AnyProduct = Product | NewerProduct;
type Row = readonly [name: string, value: string];

export const VEHICLE_NAMES = {
  firstRegistered: '初度登録',
  grade: 'グレード',
  color: '色',
  odometer: '買ったときの走行距離',
  fuel: '燃料',
  tank: 'タンクの容量',
  tire: 'タイヤのサイズ',
  oil: 'オイルの粘度',
  oilQuantity: 'オイルの量',
  battery: 'バッテリーの型',
  wiper: 'ワイパーの長さ',
} as const satisfies Record<keyof Vehicle, string>;

export const NUMBER_NAMES = {
  plate: 'ナンバー',
  chassis: '車台番号',
} as const satisfies Record<keyof VehicleNumbers, string>;

const monthText = (month: string): string =>
  month.replace(/^(\d+)-0?(\d+)$/, (_all, year: string, part: string) => `${year}年${part}月`);

export const literText = (liters: number): string => `${liters.toLocaleString('ja-JP')} L`;

const rowsOf = <T extends object>(
  names: Readonly<Record<keyof T & string, string>>,
  values: T,
  textOfItem: (name: keyof T & string, value: string | number) => string,
): Row[] =>
  (Object.keys(names) as (keyof T & string)[]).flatMap((name) => {
    const value = values[name] as string | number | undefined;
    return value === undefined ? [] : [[names[name], textOfItem(name, value)] as const];
  });

/** 入っている車両情報の、名前と値。詳細・重なりの画面・書き出しが使う */
export const vehicleRows = (vehicle: Vehicle = {}): Row[] =>
  rowsOf(VEHICLE_NAMES, vehicle, (name, value) => {
    if (typeof value === 'number') {
      return name === 'odometer' ? distanceText(value) : literText(value);
    }
    if (name === 'fuel' && isKnownFuel(value)) return FUEL_NAMES[value];
    return name === 'firstRegistered' ? monthText(value) : oneLine(value);
  });

export const numberRows = (numbers: VehicleNumbers = {}): Row[] =>
  rowsOf(NUMBER_NAMES, numbers, (_name, value) => oneLine(String(value)));

/** 買ってからの距離と、いつまでの記録か。買ったときの距離がないか、つじつまが合わなければ undefined */
export function drivenSince(
  product: AnyProduct,
  today: CalendarDate,
): { readonly distance: number; readonly on: CalendarDate } | undefined {
  const { purchasedOn, vehicle } = product;
  const start = vehicle?.odometer;
  const readings = steadyReadings(product, today);
  const newest = readings.at(-1);
  // 範囲を外れた距離は、ほかの計算と同じく使わない
  const isUsable = Number.isInteger(start) && Number(start) >= 0 && Number(start) <= MAX_ODOMETER;
  if (start === undefined || !isUsable || !newest) return undefined;
  const isUsed =
    purchasedOn === undefined ||
    readings.some(({ on, odometer }) => on === purchasedOn && odometer === start);
  const distance = newest.odometer - start;
  if (!isUsed || distance < 0 || newest.on === purchasedOn) return undefined;
  return { distance, on: newest.on };
}

/** 画面で入れるもの。どれも文字列のまま持つ */
export type VehicleFields = Readonly<Record<keyof Vehicle | keyof VehicleNumbers, string>>;

export const vehicleFields = ({
  vehicle = {},
  vehicleNumbers = {},
}: Pick<AnyProduct, 'vehicle' | 'vehicleNumbers'>): VehicleFields => ({
  firstRegistered: monthText(vehicle.firstRegistered ?? ''),
  grade: vehicle.grade ?? '',
  color: vehicle.color ?? '',
  odometer: textOf(vehicle.odometer),
  fuel: vehicle.fuel ?? '',
  tank: textOf(vehicle.tank),
  tire: vehicle.tire ?? '',
  oil: vehicle.oil ?? '',
  oilQuantity: textOf(vehicle.oilQuantity),
  battery: vehicle.battery ?? '',
  wiper: vehicle.wiper ?? '',
  plate: vehicleNumbers.plate ?? '',
  chassis: vehicleNumbers.chassis ?? '',
});

/** 元号の 1 年の、前の年と、終わりの年 */
const ERAS: Partial<Record<string, readonly [before: number, last: number]>> = {
  ...{ 令和: [2018, 99], r: [2018, 99], 平成: [1988, 31], h: [1988, 31] },
  ...{ 昭和: [1925, 64], s: [1925, 64] },
};

/** 車検証のとおりの「令和5年4月」も、「2023年4月」「2023-04」「2023/4」も読む */
export function parseMonth(text: string): string | undefined {
  const [, era = '', digits, part] =
    /^(令和|平成|昭和|r|h|s)?\s*(元|\d{1,4})\s*[-/.年]\s*(\d{1,2})\s*月?$/.exec(
      text.normalize('NFKC').trim().toLowerCase(),
    ) ?? [];
  if (digits === undefined || part === undefined) return undefined;
  const [before, last] = ERAS[era] ?? [0, 9999];
  const count = digits === '元' ? 1 : Number(digits);
  const year = before + count;
  // 元号のない「5年4月」は、いつか分からない。元号に西暦の年は付かない
  if (era === '' ? digits.length !== 4 : count < 1 || count > last) return undefined;
  const month = `${String(year)}-${part.padStart(2, '0')}`;
  return parseCalendarDate(`${month}-01`) && month;
}

export function parseLiters(text: string): number | undefined {
  const [, digits] =
    /^(\d+(?:\.\d+)?)\s*(?:l|リットル)?$/.exec(text.normalize('NFKC').trim().toLowerCase()) ?? [];
  const liters = Number(digits);
  return liters > 0 && liters <= MAX_LITERS ? liters : undefined;
}

type Parsed = string | number | undefined;
const PARSERS: Partial<Record<keyof VehicleFields, (text: string) => Parsed>> = {
  firstRegistered: parseMonth,
  odometer: (text) => parseCount(text, MAX_ODOMETER),
  tank: parseLiters,
  oilQuantity: parseLiters,
  fuel: (text) => (isKnownFuel(text) ? text : undefined),
};
const parseText = (text: string): Parsed =>
  text.trim().length <= MAX_VEHICLE_TEXT_LENGTH ? text.trim() : undefined;

/** 直していなければ、前の値をそのまま返す。範囲を外れた値も、ほかの欄を直しただけでは断らない */
function valueOf(name: keyof VehicleFields, input: VehicleFields, seen: AnyProduct): Parsed {
  const text = input[name];
  if (text === vehicleFields(seen)[name]) {
    return { ...seen.vehicleNumbers, ...seen.vehicle }[name];
  }
  return text.trim() === '' ? undefined : (PARSERS[name] ?? parseText)(text);
}

/** 決まりに合わない、はじめの欄 */
export const vehicleMistake = (
  input: VehicleFields,
  seen: AnyProduct,
): keyof VehicleFields | null =>
  (Object.keys({ ...VEHICLE_NAMES, ...NUMBER_NAMES }) as (keyof VehicleFields)[]).find(
    (name) => input[name].trim() !== '' && valueOf(name, input, seen) === undefined,
  ) ?? null;

export interface VehicleInputs {
  readonly vehicle: VehicleInput;
  readonly numbers: VehicleNumbersInput;
}

/** @returns 決まりに合わなければ null */
export function toVehicle(input: VehicleFields, seen: AnyProduct): VehicleInputs | null {
  if (vehicleMistake(input, seen) !== null) return null;
  const valuesOf = (names: object) =>
    Object.fromEntries(
      (Object.keys(names) as (keyof VehicleFields)[]).map((name) => [
        name,
        valueOf(name, input, seen),
      ]),
    );
  return { vehicle: valuesOf(VEHICLE_NAMES), numbers: valuesOf(NUMBER_NAMES) };
}

/** 買ったときの走行距離と、つじつまの合わない記録。直していなければ、確かめない */
export function vehicleMismatch(
  input: VehicleFields,
  seen: AnyProduct,
): OdometerReading | undefined {
  const odometer = valueOf('odometer', input, seen);
  const { vehicle, ...others } = seen;
  if (typeof odometer !== 'number' || !seen.purchasedOn || odometer === vehicle?.odometer) {
    return undefined;
  }
  return odometerMismatch(others, { on: seen.purchasedOn, odometer });
}

/** 車両情報の画面を開いた人に、見せていたもの */
export type SeenVehicle = Pick<Product, 'vehicle' | 'vehicleNumbers'>;
export const seenVehicle = ({ vehicle, vehicleNumbers }: AnyProduct): SeenVehicle => ({
  ...(vehicle && { vehicle }),
  ...(vehicleNumbers && { vehicleNumbers }),
});
