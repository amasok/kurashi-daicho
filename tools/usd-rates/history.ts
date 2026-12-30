import { parseCalendarDate } from '@torisetsu/domain/library';
import {
  FIRST_RATE_ON,
  follows,
  mergeRates,
  type UsdRate,
  usdSenOf,
} from '@torisetsu/domain/rates';

/** ECB の `eurofxref-hist.csv` を読む。1 行でも読めなければ、途中までのものを作らずに止める */
export function readHistory(csv: string): readonly UsdRate[] {
  const [header = '', ...lines] = csv.trim().split(/\r?\n/);
  const names = header.split(',').map((name) => name.trim());
  const [day, usd, jpy] = ['Date', 'USD', 'JPY'].map((name) => names.indexOf(name));
  if (day === undefined || usd === undefined || jpy === undefined || Math.min(day, usd, jpy) < 0) {
    throw new Error('見出しに Date・USD・JPY がありません');
  }
  const rates = mergeRates(
    lines.map((line) => {
      const cells = line.split(',').map((cell) => cell.trim());
      const on = parseCalendarDate(cells[day] ?? '');
      const sen = usdSenOf({ usd: Number(cells[usd]), jpy: Number(cells[jpy]) });
      if (!on || sen === undefined) throw new Error(`読めない行があります: ${line.slice(0, 40)}`);
      return { on, sen };
    }),
  );
  if (rates[0]?.on !== FIRST_RATE_ON) throw new Error('1999 年の初めからの分がありません');
  rates.forEach((rate, index) => {
    const before = rates[index - 1];
    if (before && !follows(before, rate)) throw new Error(`${rate.on} の値が離れすぎています`);
  });
  return rates;
}
