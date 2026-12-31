import { type CalendarDate, daysBetween } from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { createContext, use, useEffect, useSyncExternalStore } from 'react';
import type { ShownRates, ShownRatesState } from '../../rates/index.ts';
import { isInDollars, showsMoney } from '../application/assets.ts';
import { usdRateText } from '../application/price.ts';
import type { ProductEntry } from '../application/state.ts';
import { dateText } from './messages.ts';

const NONE: ShownRatesState = { status: 'failed', rates: [] };
const Shown = createContext<ShownRates>({
  subscribe: () => () => undefined,
  state: () => NONE,
  need: () => undefined,
});

/** この下の画面で使う、ドル円。app/ が渡す */
export const RatesProvider = Shown.Provider;

/** @param isNeeded ドル建てのものを出すか。出さなければ、読みに行かない */
export function useUsdRates(isNeeded: boolean): ShownRatesState {
  const shown = use(Shown);
  const state = useSyncExternalStore(shown.subscribe, shown.state, shown.state);
  useEffect(() => {
    if (isNeeded) shown.need();
  }, [isNeeded, shown]);
  return state;
}

/** 渡したものに、ドル建てがあれば読む。読み終わるまでは `isReady` が false で、途中の額を見せない */
export function useRatesFor(
  entries: readonly Pick<ProductEntry, 'product' | 'locked'>[],
): Pick<ShownRatesState, 'rates'> & { readonly isReady: boolean } {
  const isNeeded = entries.some((entry) => showsMoney(entry) && isInDollars(entry));
  const { status, rates } = useUsdRates(isNeeded);
  return { rates, isReady: !isNeeded || status !== 'waiting' };
}

/** 参照レートは営業日ごとに出る。年末年始などの休みでも、これより空かない */
const FRESH_DAYS = 7;
const SOURCE = '欧州中央銀行の参照レートから計算した値';

/** 円にするのに使ったレートと、日付と、出典。円を出す画面の 1 か所に書く。公開の値なので、隠さない */
export function RateNote({
  rate,
  today,
  left = 0,
  children,
}: {
  rate: UsdRate | undefined;
  /** レートがないので、合計に入れていないものの数 */
  left?: number;
  today: CalendarDate;
  children?: React.ReactNode;
}) {
  if (!rate) {
    return (
      <p className="aside">
        ドル円のレートを読めなかったので、ドル建てのもの
        {left > 0 && ` ${String(left)} つ`}は、円の額に入れていません。
      </p>
    );
  }
  return (
    <p className="aside">
      1 ドル {usdRateText(rate.sen)} 円（{dateText(rate.on)}）。{SOURCE}。
      {daysBetween(rate.on, today) > FRESH_DAYS && 'レートが新しくなっていません。'}
      {children}
    </p>
  );
}
