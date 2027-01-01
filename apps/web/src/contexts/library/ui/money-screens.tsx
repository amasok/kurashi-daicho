// 起動のときには読まない画面のうち、お金 (支払い・資産・配当)。1 つの塊にまとめ、late-screens.ts から読む
import type { CalendarDate } from '@torisetsu/domain/library';
import type { AssetSearch } from './asset-filter.tsx';
import { DividendPlanScreen, HighDividendScreen, YieldScreen } from './dividend-screens.tsx';
import { Drawn, type Drawings } from './drawings.tsx';
import type { ScreenProps } from './library-screens.tsx';
import type { MoneyScreen, Routes } from './navigation.ts';
import { MonthScreen } from './month.tsx';
import { PlanListScreen } from './plan-list.tsx';
import { StaleAssetsScreen } from './stale-assets.tsx';
import { TrendScreen } from './trend.tsx';

export { MoneyPane } from './money.tsx';

interface Given {
  readonly screen: ScreenProps;
  readonly today: CalendarDate;
  readonly search: AssetSearch;
}

const SCREENS: Drawings<MoneyScreen, Given> = {
  'stale-assets': (_route, { screen, today }) => (
    <StaleAssetsScreen {...screen} key="stale-assets" today={today} />
  ),
  dividends: (_route, { screen, today, search }) => (
    <DividendPlanScreen {...screen} key="dividends" today={today} search={search} />
  ),
  yields: (_route, { screen, today, search }) => (
    <YieldScreen {...screen} key="yields" today={today} search={search} />
  ),
  'high-dividends': (_route, { screen, today, search }) => (
    <HighDividendScreen {...screen} key="high-dividends" today={today} search={search} />
  ),
  plans: (_route, { screen, today, search }) => (
    <PlanListScreen {...screen} key="plans" today={today} search={search} />
  ),
  trend: (_route, { screen, today, search }) => (
    <TrendScreen {...screen} key="trend" today={today} search={search} />
  ),
  month: ({ month }, { screen, today, search }) => (
    <MonthScreen {...screen} key="month" month={month} today={today} search={search} />
  ),
};

/** お金から開いて、一覧の横か上に出すもの */
export const MoneyDetailScreen = ({
  route,
  given,
}: {
  route: Routes[MoneyScreen];
  given: Given;
}) => <Drawn drawings={SCREENS} route={route} given={given} />;
