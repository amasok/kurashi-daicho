import { type CareTask, MAX_CARE_DISTANCE, MAX_CARE_EVERY } from './product.ts';

/** 間隔の単位 */
export const CARE_UNITS = ['week', 'month'] as const;
export type CareUnit = (typeof CARE_UNITS)[number];

export const isKnownCareUnit = (unit: string): unit is CareUnit =>
  CARE_UNITS.some((known) => known === unit);

/** 使える値だけにした間隔。なければ、その間隔では目安を出さない */
export interface CareInterval {
  readonly date?: { readonly every: number; readonly unit: CareUnit };
  /** km */
  readonly distance?: number;
}

export function careInterval({
  every,
  unit,
  distance,
}: Pick<CareTask, 'every' | 'unit' | 'distance'>): CareInterval {
  return {
    ...(unit !== undefined &&
      isKnownCareUnit(unit) &&
      isWithin(every, MAX_CARE_EVERY[unit]) && { date: { every, unit } }),
    ...(isWithin(distance, MAX_CARE_DISTANCE) && { distance }),
  };
}

const isWithin = (value: number | undefined, max: number): value is number =>
  Number.isInteger(value) && Number(value) >= 1 && Number(value) <= max;

type Example = Pick<CareTask, 'name' | 'every' | 'distance'> & { readonly unit?: CareUnit };

/** 選べる候補と、はじめに入れておく間隔。どれも、足すときに変えられる */
export const CARE_EXAMPLES: { readonly [Kind in 'car' | 'home']: readonly Example[] } = {
  car: [
    { name: '洗車', every: 1, unit: 'month' },
    { name: 'オイル交換', every: 6, unit: 'month', distance: 5000 },
    { name: 'オイルフィルター', every: 12, unit: 'month', distance: 10_000 },
    { name: 'タイヤの入れ替え', every: 6, unit: 'month' },
    { name: 'ワイパー', every: 12, unit: 'month' },
    { name: 'バッテリー', every: 36, unit: 'month' },
  ],
  home: [
    { name: 'エアコンのフィルター', every: 2, unit: 'week' },
    { name: '換気扇', every: 6, unit: 'month' },
    { name: '火災報知器の電池', every: 120, unit: 'month' },
  ],
};
