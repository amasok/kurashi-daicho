// 車の記録が、数の上限まで埋まっても 31 KiB に収まること (docs/care.md の「大きさ」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addCareRecord } from './care.ts';
import { foldFills } from './fuel-fold.ts';
import {
  MAX_CARE_RECORDS,
  MAX_CARE_TASKS,
  MAX_FILLS,
  MAX_FOLDED_FILLS,
  MAX_HISTORY,
  MAX_LIVE_RECORD_BYTES,
  MIN_FILLS,
  parseProduct,
  type Product,
} from './product.ts';
import { fittedRecord, sealedBytes } from './record-input.ts';
import { careIdOf, date, file, id, without } from './test-support.ts';

const listOf = <T>(length: number, make: (index: number) => T): T[] =>
  Array.from({ length }, (_, index) => make(index));
const on = date('2026-12-28');
const price = 48_000;

/** 給油の合計の年の数。同じ車に 20 年乗る */
const YEARS = 20;
const parts = {
  basic: {
    ...{ format: 1, kind: 'car', name: '長'.repeat(10), nickname: '長'.repeat(8) },
    ...{ maker: '長'.repeat(6), model: 'ABC-DE12F', purchasedOn: on, price: 3_200_000 },
    ...{ note: '長'.repeat(300), editedAt: 1_790_000_000_000 },
    warranties: listOf(2, (index) => ({ id: id(index), type: 'maker', months: 36 })),
  },
  picture: { picture: { documentId: id(1), thumbnail: 'A'.repeat(5462) } },
  documents: {
    documents: listOf(10, (index) => ({
      ...{ id: id(index), type: 'other', name: '長'.repeat(8) },
      files: [{ ...file, id: id(index), size: 1_234_567 }],
    })),
  },
  deadlines: {
    deadlines: listOf(5, (index) => ({
      ...{ id: id(index), name: '長'.repeat(5), action: 'renew', dueOn: on, months: 24 },
      notice: [90, 30, 7],
    })),
    payments: listOf(4, (index) => ({
      ...{ id: id(index), name: '長'.repeat(5), deadlineId: id(1) },
      loan: { balance: 3_000_000, on, rate: 1234 },
    })),
  },
  /** 半分は期限の更新、半分は税や保険の金額 */
  history: {
    history: listOf(MAX_HISTORY, (index) =>
      index % 2
        ? { id: id(index), on, deadlineId: id(1), previousDueOn: on, amount: price }
        : { id: id(index), on, paymentId: id(1), amount: price, every: 12 },
    ),
  },
  vehicle: {
    vehicle: {
      ...{ firstRegistered: '2026-03', grade: '長'.repeat(8), color: '長'.repeat(8) },
      ...{ odometer: 12_345, fuel: 'regular', tank: 42, tire: '000/00R00 00H', oil: '0W-20' },
      ...{ oilQuantity: 3.5, battery: '00B00L', wiper: '650 mm / 400 mm' },
    },
    vehicleNumbers: { plate: '架空 300 あ 00-00', chassis: 'ABC00-0000000' },
  },
  care: {
    care: listOf(MAX_CARE_TASKS, (index) => ({
      ...{ id: careIdOf(index), name: '長'.repeat(8), every: 6, unit: 'month', distance: 5000 },
    })),
    careLog: listOf(MAX_CARE_RECORDS, (index) => ({
      ...{ id: careIdOf(index), taskId: careIdOf(index % 6), on, price: 5500 },
      ...{ shop: '長'.repeat(6), odometer: 45_210 },
    })),
  },
  fuel: {
    fuel: listOf(MAX_FILLS, (index) => ({
      ...{ id: careIdOf(index), on, price: 6500, quantity: 38.52, odometer: 45_210 },
      ...{ shop: '長'.repeat(6), partial: true },
    })),
    fuelYears: listOf(YEARS, (index) => ({
      ...{ year: 2026 + index, count: 50, price: 312_345, quantity: 1802.35 },
      ...{ from: 112_345, to: 124_690 },
    })),
    fuelFolded: listOf(MAX_FOLDED_FILLS, (index) => ({ id: careIdOf(100 + index) })),
  },
};
const marks = {
  agent: {
    ...{ name: 'お手伝い', at: 1_790_000_000_000, action: 'edited' },
    unchecked: [
      'vehicle',
      ...listOf(MAX_CARE_TASKS, (index) => `care:${careIdOf(index)}`),
      ...listOf(MAX_CARE_RECORDS, (index) => `careLog:${careIdOf(index)}`),
      ...listOf(MAX_FILLS, (index) => `fuel:${careIdOf(index)}`),
    ],
  },
};
const full = { ...Object.assign({}, ...Object.values(parts)), ...marks } as Product;

it('暗号の大きさは、UTF-8 のバイト数に、暗号の分を足したもの', () => {
  const note = 'aé長🚗\ud800"\n߿ࠀ\uffff';
  const product = { ...full, note };
  const utf8 = encodeURIComponent(JSON.stringify(product)).replace(/%[0-9A-F]{2}/g, '_').length;
  expect(sealedBytes(product)).toBe(utf8 + 29);
});

describe('車の記録の大きさ', () => {
  it('数の上限まで埋まり、確かめていない印が付いていれば、給油をまとめて収める', () => {
    expect(parseProduct(JSON.stringify(full)).status).toBe('editable');
    expect(sealedBytes(full)).toBeGreaterThan(MAX_LIVE_RECORD_BYTES);
    const fitted = fittedRecord(full);
    expect(sealedBytes(fitted)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    // 要る分だけをまとめる
    expect(fitted.fuel?.length).toBeGreaterThan(20);
    expect(sealedBytes(foldFills(full, (fitted.fuel?.length ?? 0) + 1))).toBeGreaterThan(
      MAX_LIVE_RECORD_BYTES,
    );
    expect(sealedBytes(foldFills(full, MIN_FILLS))).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    expect(parseProduct(JSON.stringify(fitted)).status).toBe('editable');
  });

  it('給油をすべて直していても、まとめれば収まる', () => {
    const fuel = (full.fuel ?? []).map((fill) => ({ ...fill, edited: true }));
    const fitted = fittedRecord({ ...full, fuel });
    expect(sealedBytes(fitted)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    expect(fitted.fuel?.length).toBeGreaterThanOrEqual(MIN_FILLS);
  });

  it('人が確かめて印が外れていれば、まとめなくても収まる', () => {
    const plain = without(full, 'agent');
    expect(sealedBytes(plain)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
  });

  it('更新の記録の全部に、期限と支払いの両方が入っていても、書類が 4 つで印がなければ収まる', () => {
    const history = listOf(MAX_HISTORY, (index) => ({
      ...{ id: id(index), on, deadlineId: id(1), previousDueOn: on, paymentId: id(1) },
      ...{ amount: price, every: 12 },
    }));
    const marked = { ...full, history, documents: full.documents.slice(0, 4) };
    const long = fittedRecord(without(marked, 'agent'));
    expect(sealedBytes(long)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
  });

  it('メンテを足して超えるなら、断る前に、古い給油をまとめる', () => {
    const before = fittedRecord({ ...full, careLog: full.careLog?.slice(1) ?? [] });
    const added = addCareRecord(
      before,
      {
        ...{ id: careIdOf(900), taskId: careIdOf(1), on: date('2026-12-29') },
        ...{ shop: '長'.repeat(40), note: '長'.repeat(100) },
      },
      5,
    );
    if (typeof added === 'string') throw new Error(added);
    expect(sealedBytes(added)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    const folded = (before.fuel?.length ?? 0) - (added.fuel?.length ?? 0);
    expect(folded).toBeGreaterThan(0);
    const countOf = ({ fuelYears = [] }: Product) =>
      fuelYears.reduce((sum, { count }) => sum + count, 0);
    expect(countOf(added)).toBe(countOf(before) + folded);
    expect(added.careLog?.at(-1)?.id).toBe(careIdOf(900));
  });

  it('給油をまとめても超えるときは、いまの記録を変えずに断る', () => {
    const large = { ...foldFills(full, MIN_FILLS), note: '長'.repeat(2000), careLog: [] };
    const input = {
      ...{ id: careIdOf(900), taskId: careIdOf(1), on },
      ...{ shop: '長'.repeat(40), note: '長'.repeat(100) },
    };
    const room = MAX_LIVE_RECORD_BYTES - sealedBytes(large);
    const tight = { ...large, nickname: 'a'.repeat(8 + Math.max(0, room - 100)) };
    expect(addCareRecord(tight, input, 5)).toBe('too-large');
  });
});
