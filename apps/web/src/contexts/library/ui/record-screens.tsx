// 起動のときには読まない画面。1 つの塊にまとめ、late-screens.ts から読む
import { type ComponentProps, type ReactNode } from 'react';
import type { CalendarDate } from '@torisetsu/domain/library';
import { type ProductEntry } from '../application/state.ts';
import {
  BondRateScreen,
  LotScreen,
  ProfileScreen,
  QuoteScreen,
  SplitScreen,
} from './asset-form.tsx';
import { BalanceScreen } from './balance-form.tsx';
import type { AssetSearch } from './asset-filter.tsx';
import { AskedScreen } from './asked-form.tsx';
import { type CarLogProps, CarLogScreen } from './car-log.tsx';
import { CareRecordScreen, CareTaskScreen } from './care-form.tsx';
import { DeadlineScreen } from './deadline-form.tsx';
import { DeletedScreen } from './deleted.tsx';
import { BenefitScreen } from './benefit-form.tsx';
import { DividendScreen } from './dividend-form.tsx';
import { DividendPlanScreen, HighDividendScreen, YieldScreen } from './dividend-screens.tsx';
import { DocumentScreen } from './document.tsx';
import { FillScreen } from './fuel-form.tsx';
import { HistoryScreen } from './history-form.tsx';
import { LinkScreen } from './link.tsx';
import { type Route, type Routes, type ScreenName, type TopScreen } from './navigation.ts';
import { OverlapScreen } from './overlap.tsx';
import { PaymentScreen } from './payment-form.tsx';
import { PhotoForm } from './photo-form.tsx';
import { ProductForm } from './product-form.tsx';
import { PlanScreen } from './plan-form.tsx';
import { PlanListScreen } from './plan-list.tsx';
import { ProductScreen } from './product.tsx';
import { PurchaseScreen } from './purchase-form.tsx';
import { StaleAssetsScreen } from './stale-assets.tsx';
import { StockScreen } from './stock-form.tsx';
import { StockSplitScreen } from './stock-split.tsx';
import { NewTradeScreen, TradeScreen } from './trade-form.tsx';
import { VehicleScreen } from './vehicle.tsx';
import { EditGate } from './vault.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { UnsentScreen } from './waiting.tsx';

export { MoneyPane } from './money.tsx';

/** 一覧の横か上に出す画面に渡すもの */
interface Editing {
  readonly screen: ScreenProps;
  readonly entry: ProductEntry | null;
  readonly today: CalendarDate;
}
/** そのうち、LibraryScreens の状態を使う画面に渡すもの */
interface Details extends Editing {
  /** 「見るだけ」の保管庫のものには、足す・直す・消すを出さない */
  readonly viewOnly: boolean;
  readonly search: AssetSearch;
  readonly carLog: Pick<CarLogProps, 'view' | 'onView'>;
  readonly product: Pick<
    ComponentProps<typeof ProductScreen>,
    'onGone' | 'arrived' | 'onMoved' | 'onRemoved'
  >;
  readonly adding: Pick<ComponentProps<typeof ProductForm>, 'kind' | 'onKind' | 'onAdded'>;
}

/** 1 つの画面だけを、画面いっぱいに出すもの */
type PageName = 'deleted' | 'export' | 'unsent';
/** 一覧の横か上に出すもののうち、LibraryScreens の状態を使うか、「見るだけ」でも開けるもの */
type DetailName =
  | 'product'
  | 'car-log'
  | 'document'
  | 'stale-assets'
  | 'dividends'
  | 'yields'
  | 'high-dividends'
  | 'plans'
  | 'new';
/** そのほか。navigation.ts の表に画面を足すと、まずここに入り、`EDITS` にないと型エラーになる */
type EditName = Exclude<ScreenName, TopScreen | PageName | DetailName>;
type Drawings<Name extends ScreenName, Given> = {
  readonly [Each in Name]: (route: Routes[Each], given: Given) => ReactNode;
};

/** 足す・直す画面。「見るだけ」の保管庫のものには開かせない (EditGate) */
const EDITS: Drawings<EditName, Editing> = {
  edit: (route, { screen, entry, today }) => (
    <ProductForm {...screen} key={`edit ${route.id}`} entry={entry} today={today} />
  ),
  overlap: (route, { screen, entry }) => (
    <OverlapScreen {...screen} key={`overlap ${route.id}`} entry={entry} />
  ),
  'new-document': (route, { screen, entry }) => (
    <PhotoForm
      {...screen}
      key={`new-document ${route.id}`}
      entry={entry}
      warrantyId={route.warrantyId}
    />
  ),
  picture: (route, { screen, entry }) => (
    <PhotoForm {...screen} key={`picture ${route.id}`} entry={entry} picture />
  ),
  link: (route, { screen, entry }) => (
    <LinkScreen {...screen} key={route.linkId} entry={entry} linkId={route.linkId} />
  ),
  deadline: (route, { screen, entry, today }) => (
    <DeadlineScreen
      {...screen}
      key={`deadline ${String(route.entryId)}`}
      entry={entry}
      deadlineId={route.entryId}
      today={today}
    />
  ),
  payment: (route, { screen, entry, today }) => (
    <PaymentScreen
      {...screen}
      key={`payment ${String(route.entryId)}`}
      entry={entry}
      paymentId={route.entryId}
      today={today}
    />
  ),
  history: (route, { screen, entry, today }) => (
    <HistoryScreen
      {...screen}
      key={`history ${route.entryId}`}
      entry={entry}
      entryId={route.entryId}
      today={today}
    />
  ),
  purchase: (route, { screen, entry, today }) => (
    <PurchaseScreen
      {...screen}
      key={`purchase ${route.entryId}`}
      entry={entry}
      purchaseId={route.entryId}
      today={today}
    />
  ),
  stock: (route, { screen, entry, today }) => (
    <StockScreen
      {...screen}
      key={`stock ${route.entryId}`}
      entry={entry}
      stockId={route.entryId}
      today={today}
    />
  ),
  care: (route, { screen, entry, today }) => (
    <CareTaskScreen
      {...screen}
      key={`care ${String(route.entryId)}`}
      entry={entry}
      taskId={route.entryId}
      today={today}
    />
  ),
  'care-record': (route, { screen, entry, today }) => (
    <CareRecordScreen
      {...screen}
      key={`care-record ${route.entryId}`}
      entry={entry}
      recordId={route.entryId}
      today={today}
    />
  ),
  fill: (route, { screen, entry, today }) => (
    <FillScreen
      {...screen}
      key={`fill ${route.entryId}`}
      entry={entry}
      fillId={route.entryId}
      today={today}
    />
  ),
  vehicle: (route, { screen, entry }) => (
    <VehicleScreen {...screen} key={`vehicle ${route.id}`} entry={entry} />
  ),
  lot: (route, { screen, entry, today }) => (
    <LotScreen
      {...screen}
      key={`lot ${String(route.entryId)}`}
      entry={entry}
      lotId={route.entryId}
      today={today}
    />
  ),
  'new-trade': (route, { screen, entry, today }) => (
    <NewTradeScreen
      {...screen}
      key={`new-trade ${route.lotId}`}
      entry={entry}
      lotId={route.lotId}
      today={today}
    />
  ),
  plan: (route, { screen, entry, today }) => (
    <PlanScreen
      {...screen}
      key={`plan ${route.lotId}`}
      entry={entry}
      lotId={route.lotId}
      today={today}
    />
  ),
  asked: (route, { screen, entry, today }) => (
    <AskedScreen {...screen} key={`asked ${route.on}`} entry={entry} on={route.on} today={today} />
  ),
  trade: (route, { screen, entry, today }) => (
    <TradeScreen
      {...screen}
      key={`trade ${route.entryId}`}
      entry={entry}
      tradeId={route.entryId}
      today={today}
    />
  ),
  split: (route, { screen, entry, today }) => (
    <SplitScreen {...screen} key={`split ${route.id}`} entry={entry} today={today} />
  ),
  'stock-split': (route, { screen, entry, today }) => (
    <StockSplitScreen
      {...screen}
      key={`stock-split ${String(route.entryId)}`}
      entry={entry}
      splitId={route.entryId}
      today={today}
    />
  ),
  quote: (route, { screen, entry, today }) => (
    <QuoteScreen
      {...screen}
      key={`quote ${String(route.entryId)}`}
      entry={entry}
      on={route.entryId}
      today={today}
    />
  ),
  balance: (route, { screen, entry, today }) => (
    <BalanceScreen
      {...screen}
      key={`balance ${String(route.entryId)}`}
      entry={entry}
      on={route.entryId}
      today={today}
    />
  ),
  dividend: (route, { screen, entry, today }) => (
    <DividendScreen
      {...screen}
      key={`dividend ${String(route.entryId)}`}
      entry={entry}
      recordId={route.entryId}
      today={today}
    />
  ),
  benefit: (route, { screen, entry, today }) => (
    <BenefitScreen
      {...screen}
      key={`benefit ${String(route.entryId)}`}
      entry={entry}
      benefitId={route.entryId}
      today={today}
    />
  ),
  rate: (route, { screen, entry, today }) => (
    <BondRateScreen {...screen} key={`rate ${route.id}`} entry={entry} today={today} />
  ),
  profile: (route, { screen, entry, today }) => (
    <ProfileScreen {...screen} key={`profile ${route.id}`} entry={entry} today={today} />
  ),
};

/** 見る画面と、登録。直せるかは、画面ごとに決める */
const DETAILS: Drawings<DetailName, Details> = {
  product: (route, { screen, entry, today, viewOnly, product }) => (
    <ProductScreen
      {...screen}
      {...product}
      key={route.id}
      writable={screen.writable && !viewOnly}
      entry={entry}
      today={today}
    />
  ),
  'car-log': (route, { screen, entry, today, viewOnly, carLog }) => (
    <CarLogScreen
      {...screen}
      {...carLog}
      key={`car-log ${route.id}`}
      entry={entry}
      today={today}
      canEdit={screen.writable && !viewOnly}
    />
  ),
  document: (route, { screen, entry, viewOnly }) => (
    <DocumentScreen
      {...screen}
      key={route.documentId}
      entry={entry}
      viewOnly={viewOnly}
      documentId={route.documentId}
    />
  ),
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
  new: (_route, { screen, today, adding }) => (
    <ProductForm {...screen} {...adding} key="new" entry={null} today={today} isNew />
  ),
};

/** 1 つだけで出す画面 */
const PAGES: Drawings<
  PageName,
  { readonly screen: ScreenProps; readonly exportScreen: ReactNode }
> = {
  deleted: (_route, { screen }) => <DeletedScreen {...screen} />,
  export: (_route, { exportScreen }) => exportScreen,
  unsent: (_route, { screen }) => <UnsentScreen {...screen} />,
};

/** 画面の名前から選んで描く。描く途中の例外を ScreenBoundary が受けられるように、部品にする */
function Drawn<Name extends ScreenName, Given>({
  drawings,
  route,
  given,
}: {
  drawings: Drawings<Name, Given>;
  route: Routes[Name];
  given: Given;
}): ReactNode {
  // 名前と、道から読んだものの組は、`Routes` が決めている
  const drawing = drawings[route.screen] as (route: Routes[Name], given: Given) => ReactNode;
  return drawing(route, given);
}

const isIn = <Name extends ScreenName>(
  drawings: { readonly [Each in Name]: unknown },
  route: Route,
): route is Routes[Name] => Object.hasOwn(drawings, route.screen);

/** 一覧の横か上に出すもの */
export function DetailScreen({
  path,
  route,
  given,
}: {
  path: string;
  route: Routes[DetailName | EditName];
  given: Details;
}) {
  if (isIn(DETAILS, route)) return <Drawn drawings={DETAILS} route={route} given={given} />;
  const { state, navigation } = given.screen;
  return (
    <EditGate key={path} state={state} entry={given.entry} navigation={navigation}>
      <Drawn drawings={EDITS} route={route} given={given} />
    </EditGate>
  );
}

/** 画面いっぱいに出すもの */
export const PageScreen = ({
  route,
  ...given
}: {
  route: Routes[PageName];
  screen: ScreenProps;
  exportScreen: ReactNode;
}) => <Drawn drawings={PAGES} route={route} given={given} />;
