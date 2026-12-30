import { type CalendarDate, isDollar, type Lot, type LotInput } from '@torisetsu/domain/library';
import { isUsdSen, rateOn, type UsdRate } from '@torisetsu/domain/rates';
import type { UsdRateReader } from './ports.ts';
import type { AnyProduct } from './records.ts';

// ドル建てを円にするレートを、サーバーの表から読む (docs/assets.md の「ドル建て」の「エージェント」)。
// ドル建てのものが 1 つもなければ、読まない

/** いまのレート。取れない日が続けば、最後に取れたもの */
export const rateNow = async (
  rates: UsdRateReader,
  products: readonly (AnyProduct | undefined)[],
  today: CalendarDate,
): Promise<UsdRate | undefined> =>
  products.some((product) => isDollar(product?.asset)) ? (await rates.on([today]))[0] : undefined;

/** 買ったか売った日の、1 ドルの銭を引くもの。近い日のものがなければ undefined */
export async function ratesOnDates(
  rates: UsdRateReader,
  dates: readonly (string | null | undefined)[],
): Promise<(on: string | undefined) => number | undefined> {
  const wanted = [...new Set(dates.flatMap((on) => on ?? []))] as CalendarDate[];
  const rows = wanted.length > 0 ? await rates.on(wanted) : [];
  const found = new Map<string | undefined, number | undefined>(
    wanted.map((on, index) => {
      const row = rows[index];
      return [on, row && rateOn([row], on)?.sen];
    }),
  );
  return (on) => found.get(on);
}

/** 道具で渡す、1 ドルの円。小数 2 桁までなのは、確かめてある */
export const senOf = (usdRate: number): number => Math.round(usdRate * 100);
export const yenOfSen = (sen: number): number => sen / 100;

/** 渡されたレート。渡されなければ、額か日付を変えたときだけ、その日のものを引く。null なら空にする */
export function usdSenFor(
  change: { readonly usdRate?: number | null | undefined },
  { cost, on }: { readonly cost: number | undefined; readonly on: string | undefined },
  found: (Pick<LotInput, 'cost' | 'usdSen'> & { readonly on: string | undefined }) | undefined,
  usdSenOn: (on: string | undefined) => number | undefined,
): number | undefined {
  if (cost === undefined || change.usdRate === null) return undefined;
  if (change.usdRate !== undefined) return senOf(change.usdRate);
  const isSameDay = found !== undefined && found.on === on;
  if (isSameDay && (found.usdSen !== undefined || found.cost === cost)) return found.usdSen;
  return usdSenOn(on);
}

/** ドル建ての、買ったか売った日のレート。円の差を出せないことを、黙っていない */
export const shownRate = (
  asset: AnyProduct['asset'],
  { usdSen, ...item }: Pick<Lot, 'cost' | 'usdSen'> & { readonly price?: number },
) =>
  !isDollar(asset) || (item.cost === undefined && item.price === undefined)
    ? {}
    : usdSen === undefined || !isUsdSen(usdSen)
      ? { rateUnknown: true }
      : { usdRate: yenOfSen(usdSen) };
