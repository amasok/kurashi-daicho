import { isUsdSen } from '../currency/index.ts';
import { addDays, daysBetween, parseCalendarDate } from '../library/index.ts';
import type { UsdRate } from './usd.ts';

// 1999 年からのレートを、画面に小さく付けるための形。はじめの 1 つの後は、前との差だけを並べる

export interface PackedRates {
  /** はじめの日 */
  readonly from: string;
  /** `日の差:銭の差` を空白で並べる。日の差が 1 なら、銭の差だけ。はじめのものは、銭の値 */
  readonly steps: string;
}

export function packRates(rates: readonly UsdRate[]): PackedRates {
  const steps = rates.map(({ on, sen }, index) => {
    const before = rates[index - 1];
    if (!before) return String(sen);
    const days = daysBetween(before.on, on);
    return `${days === 1 ? '' : `${String(days)}:`}${String(sen - before.sen)}`;
  });
  return { from: rates[0]?.on ?? '', steps: steps.join(' ') };
}

/** @returns 形が違えば undefined */
export function unpackRates({ from, steps }: PackedRates): readonly UsdRate[] | undefined {
  let on = parseCalendarDate(from);
  let sen = 0;
  const rates: UsdRate[] = [];
  for (const step of steps.split(' ')) {
    const [, days = '1', change] = /^(?:(\d{1,3}):)?(-?\d{1,6})$/.exec(step) ?? [];
    if (!on || change === undefined) return undefined;
    if (rates.length > 0) on = addDays(on, Number(days));
    sen += Number(change);
    if (!isUsdSen(sen)) return undefined;
    rates.push({ on, sen });
  }
  return rates;
}
