// 契約のテストの部品。値はどれも架空のもの
import type * as z from 'zod';

export const ID = '00000000-0000-4000-8000-000000000001';
export const OTHER = '00000000-0000-4000-8000-000000000002';
/** 重ならない ID */
export const ids = (count: number): string[] =>
  Array.from({ length: count }, (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`);

/** その大きさのバイト列の base64url。先頭の 1 バイトは形式の版 */
export function bytes(length: number, version = 1): string {
  const head = version === 1 ? 'AQ' : 'Ag';
  return head + 'A'.repeat(Math.ceil((length * 4) / 3) - 2);
}
export const KEY = bytes(32);
export const WRAP = bytes(61);
export const PUBLIC_KEY = `BA${'A'.repeat(85)}`;

export const accepts = (schema: z.ZodType, value: unknown): boolean =>
  schema.safeParse(value).success;

/** 1 つの項目を、除いたもの */
export const without = <T extends object>(value: T, name: keyof T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== name)) as Partial<T>;
