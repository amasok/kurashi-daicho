import { markItemChecked } from './agent-mark.ts';
import { parseCalendarDate } from './calendar-date.ts';
import { without } from './entries.ts';
import { accepts, kindOf } from './kinds.ts';
import { oneLine } from './links.ts';
import { isOdometer } from './odometer.ts';
import {
  MAX_LITERS,
  MAX_VEHICLE_TEXT_LENGTH,
  type Product,
  type Vehicle,
  type VehicleNumbers,
} from './product.ts';
import { fits, sized } from './record-input.ts';

// 車両情報と、エージェントに見せない番号 (docs/care.md)

/** 燃料の種類 */
export const FUEL_TYPES = ['regular', 'premium', 'diesel', 'electric'] as const;
export type FuelType = (typeof FUEL_TYPES)[number];
export const FUEL_NAMES: Readonly<Record<FuelType, string>> = {
  regular: 'レギュラー',
  premium: 'ハイオク',
  diesel: '軽油',
  electric: '電気',
};

export const isKnownFuel = (fuel: string): fuel is FuelType =>
  FUEL_TYPES.some((known) => known === fuel);

type Value = string | number;
type InputOf<T> = { readonly [Name in keyof T]?: T[Name] | undefined };
/** 省いたものと、空の文字列は、なくす */
export type VehicleInput = InputOf<Vehicle>;
export type VehicleNumbersInput = InputOf<VehicleNumbers>;

const isText = (value: Value) =>
  typeof value === 'string' && fits(value, MAX_VEHICLE_TEXT_LENGTH, undefined);
const isLiters = (value: Value) => typeof value === 'number' && value > 0 && value <= MAX_LITERS;

const VEHICLE: Readonly<Record<keyof Vehicle, (value: Value) => boolean>> = {
  firstRegistered: (value) => parseCalendarDate(`${String(value)}-01`) !== undefined,
  grade: isText,
  color: isText,
  odometer: (value) => typeof value === 'number' && isOdometer(value),
  fuel: (value) => typeof value === 'string' && isKnownFuel(value),
  tank: isLiters,
  tire: isText,
  oil: isText,
  oilQuantity: isLiters,
  battery: isText,
  wiper: isText,
};
const NUMBERS: Readonly<Record<keyof VehicleNumbers, (value: Value) => boolean>> = {
  plate: isText,
  chassis: isText,
};

/** 車両情報を替える。知らない項目と、前から入っている範囲を外れた値は残せる */
export const withVehicle = (
  product: Product,
  input: VehicleInput,
  now: number,
): Product | 'invalid' | 'too-large' => replaced(product, 'vehicle', input, VEHICLE, now);

/** ナンバーと車台番号を替える。画面だけが使う。エージェントの道具から呼ばない */
export const withVehicleNumbers = (
  product: Product,
  input: VehicleNumbersInput,
  now: number,
): Product | 'invalid' | 'too-large' => replaced(product, 'vehicleNumbers', input, NUMBERS, now);

function replaced(
  product: Product,
  item: 'vehicle' | 'vehicleNumbers',
  input: Readonly<Record<string, Value | undefined>>,
  checks: Readonly<Record<string, (value: Value) => boolean>>,
  now: number,
): Product | 'invalid' | 'too-large' {
  if (!accepts(kindOf(product), 'vehicle')) return 'invalid';
  const before = (product[item] ?? {}) as Readonly<Record<string, Value | undefined>>;
  const values: [string, Value][] = [];
  for (const [name, check] of Object.entries(checks)) {
    const given = input[name];
    const value = typeof given === 'string' ? oneLine(given).trim() : given;
    if (value === undefined || value === '') continue;
    const known = before[name];
    const isKept = value === (typeof known === 'string' ? oneLine(known).trim() : known);
    if (!isKept && !check(value)) return 'invalid';
    values.push([name, value]);
  }
  const next = { ...without(before, Object.keys(checks)), ...Object.fromEntries(values) };
  return sized(product, {
    ...without(markItemChecked(product, item), [item]),
    ...(Object.keys(next).length > 0 && { [item]: next }),
    editedAt: now,
  });
}
