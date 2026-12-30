import { type CalendarDate, parseCalendarDate, type RateGuide } from '@torisetsu/domain/library';
import { latestRate, rateOn, type UsdRate } from '@torisetsu/domain/rates';
import { usdRateText } from './price.ts';

// ドル建ての持ち分と売買の、その日のレートの欄 (docs/assets.md の「買った日のレート」)

/** 記録にないレートを、計算のときだけ補うもの。休みの日の扱いは、欄に入れるものと同じ */
export const rateGuide = (rates: readonly UsdRate[], today: CalendarDate): RateGuide => ({
  on: (day) => rateOn(rates, day)?.sen,
  now: latestRate(rates, today)?.sen,
});

/** `kept` は触っていない。`auto` は、直した後で、その日のレートに戻した。どちらも、日付を替えると付いてくる */
export type RateEntry = 'kept' | 'auto' | { readonly text: string };

/** 直す前の日付とレート */
export interface RatedDay {
  readonly on: CalendarDate | undefined;
  readonly usdSen: number | undefined;
}

export interface ShownRate {
  /** 欄に出す文字。保存するのも、これ */
  readonly text: string;
  /** その日のレート。いつのものかは `on` で分かる */
  readonly found: UsdRate | undefined;
}

const rateAt = (rates: readonly UsdRate[], text: string | undefined): UsdRate | undefined => {
  const on = text === undefined ? undefined : parseCalendarDate(text);
  return on && rateOn(rates, on);
};

/** @param on 欄に入っている日付。空でもよい */
export function shownRate(
  entry: RateEntry,
  on: string,
  before: RatedDay | undefined,
  rates: readonly UsdRate[],
): ShownRate {
  const found = rateAt(rates, on);
  if (typeof entry === 'object') return { text: entry.text, found };
  if (entry === 'kept' && before?.usdSen !== undefined) {
    // 人が直した値かどうかは残していないので、その日のレートと同じなら、入れたままとみなす。レートを読めないときは
    // 分からないので、日付を替えたら、前の日のものを残さない
    const isTyped = rates.length > 0 && rateAt(rates, before.on)?.sen !== before.usdSen;
    if (on === (before.on ?? '') || isTyped) return { text: usdRateText(before.usdSen), found };
  }
  return { text: found ? usdRateText(found.sen) : '', found };
}

/** 保存するもの */
export const rateTextOf = (entry: RateEntry): string =>
  typeof entry === 'object' ? entry.text : '';
