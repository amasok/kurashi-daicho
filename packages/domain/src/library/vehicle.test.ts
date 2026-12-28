import { describe, expect, it } from 'vitest';
import { mergeProducts } from './merge.ts';
import { odometerMismatch } from './odometer.ts';
import { parseProduct, type Product, type Vehicle } from './product.ts';
import { searchKeys } from './search.ts';
import { careIdOf, date, everything } from './test-support.ts';
import { withVehicle, withVehicleNumbers } from './vehicle.ts';

const { vehicle = {}, vehicleNumbers = {} } = everything;

describe('車両情報を替える', () => {
  it('省いたものはなくなり、知らない項目は残り、すべてなくせば項目ごと外れる', () => {
    const from = { ...everything, vehicle: { ...vehicle, later: 1 } as Vehicle };
    const after = withVehicle(from, { oil: ' 0W-20 ', oilQuantity: 3.5, color: '' }, 5);
    expect(after).toMatchObject({ editedAt: 5 });
    expect((after as Product).vehicle).toEqual({ oil: '0W-20', oilQuantity: 3.5, later: 1 });
    expect(withVehicle(everything, {}, 5)).not.toHaveProperty('vehicle');
    expect(withVehicleNumbers(everything, {}, 5)).not.toHaveProperty('vehicleNumbers');
  });

  it('範囲を外れた値を断り、前から入っているものは断らない', () => {
    for (const wrong of [
      ...[{ firstRegistered: '2026-13' }, { firstRegistered: '2026' }, { fuel: 'water' }],
      ...[{ tank: 0 }, { tank: -1 }, { tank: 1000 }, { tank: NaN }, { odometer: -1 }],
      ...[{ odometer: 1.5 }, { oilQuantity: 0 }, { tire: '長'.repeat(41) }],
    ]) {
      expect(withVehicle(everything, wrong, 5), JSON.stringify(wrong)).toBe('invalid');
    }
    expect(withVehicleNumbers(everything, { plate: '長'.repeat(41) }, 5)).toBe('invalid');
    const odd = { fuel: 'hydrogen', tank: -1, tire: '長'.repeat(100) };
    expect((withVehicle({ ...everything, vehicle: odd }, odd, 5) as Product).vehicle).toEqual(odd);
  });

  it('車だけに入れられる', () => {
    for (const kind of ['home', 'product', 'supply']) {
      expect(withVehicle({ ...everything, kind }, { color: '白' }, 5)).toBe('invalid');
      expect(withVehicleNumbers({ ...everything, kind }, { plate: '1' }, 5)).toBe('invalid');
    }
  });

  it('読むときは、年月の形と型だけを見る', () => {
    const read = (fields: object) =>
      parseProduct(JSON.stringify({ ...everything, vehicle: fields })).status;
    expect(read({ firstRegistered: '2026-02' })).toBe('editable');
    for (const wrong of [{ firstRegistered: '2026-2' }, { firstRegistered: 2026 }, { tank: '4' }]) {
      expect(read(wrong)).toBe('invalid');
    }
  });
});

it('両方が変えたら、車両情報と番号を、それぞれ 1 つの値として選んでもらう', () => {
  const edit = (color: string, plate: string): Product => ({
    ...everything,
    ...{ vehicle: { ...vehicle, color }, vehicleNumbers: { ...vehicleNumbers, plate } },
  });
  const [mine, theirs] = [edit('赤', '1'), edit('青', '2')];
  const versions = { base: everything, mine, theirs };
  expect(mergeProducts(versions)).toEqual({
    status: 'conflicted',
    conflicts: (['vehicle', 'vehicleNumbers'] as const).map((item) => ({
      ...{ key: item, item, mine: mine[item], theirs: theirs[item] },
    })),
  });
  const fuel = (value: string) => ({ ...everything, vehicle: { ...vehicle, fuel: value } });
  const unseen = { base: everything, mine: fuel('a'), theirs: fuel('b') };
  expect(mergeProducts(unseen)).toEqual({ status: 'update-required' });
});

it('番号は、検索の言葉に入れない', () => {
  const keys = searchKeys(everything).join(' ');
  expect(keys).not.toMatch(/00000|300/);
});

it('つじつまの合わない走行距離を、直している記録を除いて見つける', () => {
  const record = (number: number, on: string, odometer: number) => ({
    ...{ id: careIdOf(number), taskId: careIdOf(1), on: date(on), odometer },
  });
  const car = {
    ...everything,
    careLog: [record(1, '2026-10-01', 12_000), record(2, '2026-12-01', 13_000)],
  };
  const check = (on: string, odometer: number, id?: string) =>
    odometerMismatch(car, { id, on: date(on), odometer })?.odometer;
  expect(check('2026-12-20', 13_500)).toBeUndefined();
  expect(check('2026-12-20', 1_350)).toBe(13_000);
  expect(check('2026-12-20', 135_000)).toBe(13_000);
  expect(check('2026-11-01', 13_001)).toBe(13_000);
  expect(check('2026-12-01', 12_500, careIdOf(2))).toBeUndefined();
  expect(check('2026-12-01', 12_999)).toBeUndefined();
});
