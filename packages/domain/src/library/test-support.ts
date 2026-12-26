// テストだけが使う道具。製品は架空のもの
import { type CalendarDate, parseCalendarDate } from './calendar-date.ts';
import type { Product, ProductDocument, ProductFile, Warranty } from './product.ts';

export function id(number: number): string {
  return `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
}

export function date(text: string): CalendarDate {
  const parsed = parseCalendarDate(text);
  if (!parsed) throw new Error(`暦にない日: ${text}`);
  return parsed;
}

/** 項目を除いた写し */
export function without<T extends object, Name extends keyof T>(
  value: T,
  ...names: Name[]
): Omit<T, Name> {
  return Object.fromEntries(
    Object.entries(value).filter(([name]) => !names.includes(name as Name)),
  ) as Omit<T, Name>;
}

export const file: ProductFile = {
  id: id(31),
  key: 'A'.repeat(43),
  type: 'pdf',
  size: 1000,
  pages: 12,
};

export const document: ProductDocument = {
  id: id(21),
  type: 'manual',
  name: '取扱説明書',
  files: [file],
};

export const warranty = { id: id(11), type: 'maker', months: 12 } as const satisfies Warranty;

export const product: Product = {
  format: 1,
  name: 'ほしぞら炊飯器',
  maker: 'ほしぞら電機',
  model: 'HZ-100',
  purchasedOn: date('2026-03-14'),
  warranties: [warranty],
  documents: [document],
  editedAt: 1000,
};
