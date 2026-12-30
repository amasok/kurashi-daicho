import {
  type ComponentType,
  type ReactNode,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Bytes } from '@torisetsu/crypto';
import type { Kind } from '@torisetsu/domain/library';
import { keeperOf } from '../application/asset-filter.ts';
import { hasLotOf } from '../application/assets.ts';
import type { Library } from '../application/library.ts';
import {
  filterKinds,
  type ListItem,
  listDisposed,
  listProducts,
  search,
} from '../application/lists.ts';
import { type LibraryState, needsCheck, shownVaultOf, vaultOf } from '../application/state.ts';
import {
  BondRateScreen,
  LotScreen,
  ProfileScreen,
  QuoteScreen,
  SplitScreen,
} from './asset-form.tsx';
import type { AssetSearch } from './asset-filter.tsx';
import { AskedScreen } from './asked-form.tsx';
import { CarLogLoader } from './car-log-loader.tsx';
import type { CarLogView } from './car-log.tsx';
import { CareRecordScreen, CareTaskScreen } from './care-form.tsx';
import { DeadlineScreen } from './deadline-form.tsx';
import { DeadlinesPane } from './deadlines.tsx';
import { DeletedScreen } from './deleted.tsx';
import { BenefitScreen } from './benefit-form.tsx';
import { DividendScreen } from './dividend-form.tsx';
import { DividendPlanScreen, HighDividendScreen, YieldScreen } from './dividend-screens.tsx';
import { DocumentScreen } from './document.tsx';
import { FillScreen } from './fuel-form.tsx';
import { HistoryScreen } from './history-form.tsx';
import { LinkScreen } from './link.tsx';
import { ListPane, type Picked } from './list.tsx';
import { calledName, type Delivery, vaultName } from './messages.ts';
import { keepMoneyChoice, loadMoneyChoice } from './money-choice.ts';
import { MoneyPane } from './money.tsx';
import { KindChoice } from './kind-choice.tsx';
import {
  HAS_MODAL,
  LIST_PATH,
  type Navigation,
  routeOf,
  type TopPath,
  topScreen,
} from './navigation.ts';
import { OverlapScreen } from './overlap.tsx';
import { Heading } from './parts.tsx';
import { PaymentScreen } from './payment-form.tsx';
import { PhotoForm } from './photo-form.tsx';
import { ProductForm } from './product-form.tsx';
import { PlanScreen } from './plan-form.tsx';
import { ProductScreen } from './product.tsx';
import { PurchaseScreen } from './purchase-form.tsx';
import { ScreenBoundary } from './screen-boundary.tsx';
import { StaleAssetsScreen } from './stale-assets.tsx';
import { StockScreen } from './stock-form.tsx';
import { StockSplitScreen } from './stock-split.tsx';
import { NewTradeScreen, TradeScreen } from './trade-form.tsx';
import type { TopPaneProps } from './top-pane.tsx';
import { useToday } from './use-today.ts';
import { VehicleScreen } from './vehicle.tsx';
import { EditGate } from './vault.tsx';
import { UnsentScreen } from './waiting.tsx';
import './library.css';

/** どの画面にも渡すもの */
export interface ScreenProps {
  readonly library: Library;
  readonly state: LibraryState;
  readonly navigation: Navigation;
  /** 登録や編集をしてよい。端末に残せるなら、つながっていなくてもできる */
  readonly writable: boolean;
  readonly delivery: Delivery;
  readonly online: boolean;
  /** PDF を、鍵のない部屋で描いて見せる。app/ が用意する */
  readonly PdfView: ComponentType<{
    /** 同じ PDF を出している間は、同じものを渡す */
    bytes: Bytes;
    title: string;
  }>;
}

/** 一覧と製品を横に並べる幅。styles.css と同じ値 */
const WIDE = matchMedia('(min-width: 1040px)');
/** タブが下にある幅。styles.css と同じ値 */
const NARROW = matchMedia('(max-width: 799px)');
const useMatch = (query: MediaQueryList) =>
  useSyncExternalStore(
    (listener) => {
      query.addEventListener('change', listener);
      return () => {
        query.removeEventListener('change', listener);
      };
    },
    () => query.matches,
  );

/** 製品の画面。場所 (path) から選ぶ */
export function LibraryScreens({
  path,
  top,
  bars,
  barsBehind,
  exportScreen,
  ...screen
}: ScreenProps & {
  path: string;
  /** 最後に見ていた、期限・一覧・お金。製品を開いている間は、横に残す */
  top: TopPath;
  /** つながりなどの知らせ */
  bars: ReactNode;
  /** シートの裏に残す、一覧の側の知らせ。シートを開いたときに、裏が動かないようにする */
  barsBehind: ReactNode;
  /** 書き出す画面。鍵を確かめるので、app/ が用意する */
  exportScreen: ReactNode;
}) {
  const { state, navigation } = screen;
  const route = routeOf(path) ?? { screen: topScreen(top) };
  const topName = topScreen(top);
  const wide = useMatch(WIDE);
  const narrow = useMatch(NARROW);
  const today = useToday();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Kind | null>(null);
  /** 登録する種類。選ぶ前と、登録の画面を離れたら null */
  const [newKind, setNewKind] = useState<Kind | null>(null);
  if (route.screen !== 'new' && newKind !== null) setNewKind(null);
  /** 道で決まっている、登録する種類 */
  const fixedKind = route.screen === 'new' ? (route.kind ?? null) : null;
  const isSheet = route.screen === 'new' && (fixedKind ?? newKind) === null && narrow && HAS_MODAL;
  /** 製品を開いて戻っても、「確かめるもの」に絞ったままにする */
  const [unchecked, setUnchecked] = useState(false);
  const [money, setMoney] = useState(() => loadMoneyChoice());
  /** 期限・一覧・お金に戻ったときに伝えること。そこから離れたら消す */
  const [notice, setNotice] = useState<string | null>(null);
  /** 別の保管庫へ移した記録と、移した先で伝えること */
  const [arrival, setArrival] = useState<{ readonly from: string; readonly text: string } | null>(
    null,
  );
  const openId = 'id' in route ? route.id : null;
  /** 車の記録で選んだ期間と、開いた所。1 件を直して戻っても、同じ場所に帰れるようにする */
  const [carLogView, setCarLogView] = useState<CarLogView | null>(null);
  if (
    carLogView &&
    !(['car-log', 'fill', 'care-record'].includes(route.screen) && openId === carLogView.id)
  ) {
    setCarLogView(null);
  }
  // 開いている記録が別の保管庫へ移されたら、移した先を開く
  const movedId =
    openId !== null &&
    ['product', 'document', 'car-log'].includes(route.screen) &&
    !state.entries.some(({ id }) => id === openId)
      ? (state.movedIds.get(openId) ?? null)
      : null;
  useEffect(() => {
    if (openId !== null && movedId !== null) {
      navigation.goTo(path.replace(openId, movedId), { replace: true });
    }
  }, [openId, movedId, path, navigation]);
  if (arrival && openId !== arrival.from && openId !== state.movedIds.get(arrival.from)) {
    setArrival(null);
  }
  /** 一覧で、まとめて移すために選んでいるもの。幅が替わっても残す */
  const [picked, setPicked] = useState<Picked | null>(null);
  if (picked && topName !== 'list') setPicked(null);
  const items = useMemo(() => listProducts(state.entries, today), [state.entries, today]);
  const disposed = useMemo(() => listDisposed(state.entries), [state.entries]);
  // 数が多いときも、打つのを待たせない
  const searched = useDeferredValue(query);
  const found = useMemo(
    () => (searched.trim() === '' ? [] : search([...items, ...disposed], searched)),
    [items, disposed, searched],
  );
  const [assetQuery, setAssetQuery] = useState('');
  const assetSearched = useDeferredValue(assetQuery);
  const assetSearch: AssetSearch = {
    ...{ query: assetQuery, searched: assetSearched },
    onQuery: setAssetQuery,
  };
  // 期限・一覧・お金を行き来したら、検索を終える。製品を開いて戻ったときは残す
  const [searchedIn, setSearchedIn] = useState(top);
  if (top !== searchedIn) {
    setSearchedIn(top);
    setQuery('');
    setAssetQuery('');
  }
  if (route.screen !== topName && !isSheet && notice !== null) setNotice(null);
  // すべて確かめ終わったら、絞るのをやめる。後から 1 つ届いても、勝手に絞り直さない
  if (unchecked && ![...items, ...disposed].some(({ entry }) => needsCheck(state, entry))) {
    setUnchecked(false);
  }
  if (kind !== null && !filterKinds(items, disposed).includes(kind)) setKind(null);

  if (state.status === 'unavailable') {
    return (
      <>
        {bars}
        <main className="column screen">
          <Heading className="heading cover-status">準備中</Heading>
        </main>
      </>
    );
  }
  if (route.screen === 'deleted') {
    return (
      <>
        {bars}
        <DeletedScreen {...screen} />
      </>
    );
  }

  if (route.screen === 'export') {
    return (
      <>
        {bars}
        {exportScreen}
      </>
    );
  }

  if (route.screen === 'unsent') {
    return (
      <>
        {bars}
        <UnsentScreen {...screen} />
      </>
    );
  }

  const selected = 'id' in route ? route.id : null;
  const vault = shownVaultOf(state);
  const inVault = (all: readonly ListItem[]) =>
    vault ? all.filter(({ entry }) => entry.vaultId === vault.id) : all;
  const pane: TopPaneProps = {
    ...screen,
    ...{ items, disposed, selected, notice, query, found },
    bars: isSheet ? barsBehind : bars,
    choosing: isSheet,
    vaultNameOf: (found) => {
      const holder = vaultOf(state, found);
      return holder && state.vaults.length > 1 ? vaultName(holder) : undefined;
    },
    onQuery: setQuery,
    settled: query === searched,
  };
  const list =
    topName === 'list' ? (
      <ListPane
        {...pane}
        key="list"
        shown={inVault(items)}
        shownDisposed={inVault(disposed)}
        kind={kind}
        onKind={setKind}
        unchecked={unchecked}
        onUnchecked={setUnchecked}
        onNotice={setNotice}
        picked={picked}
        onPicked={setPicked}
      />
    ) : topName === 'money' ? (
      <MoneyPane
        {...pane}
        key="money"
        shown={inVault(items)}
        today={today}
        search={assetSearch}
        Sheet={narrow && HAS_MODAL ? navigation.Sheet : undefined}
        choice={money}
        onChoice={(choice) => {
          setMoney(choice);
          keepMoneyChoice(choice);
        }}
      />
    ) : (
      <DeadlinesPane
        {...pane}
        key="deadlines"
        today={today}
        onReminders={() => {
          setKind('todo');
          setUnchecked(false);
          setQuery('');
          navigation.goTo(LIST_PATH);
        }}
      />
    );
  const entry = state.entries.find(({ id }) => id === selected) ?? null;
  const holder = entry && vaultOf(state, entry);
  /** 「見るだけ」の保管庫のものには、足す・直す・消すを出さない */
  const viewOnly = holder?.canChange === false;
  const form =
    route.screen === 'edit' ? (
      <ProductForm {...screen} key={`edit ${route.id}`} entry={entry} today={today} />
    ) : route.screen === 'overlap' ? (
      <OverlapScreen {...screen} key={`overlap ${route.id}`} entry={entry} />
    ) : route.screen === 'new-document' ? (
      <PhotoForm
        {...screen}
        key={`new-document ${route.id}`}
        entry={entry}
        warrantyId={route.warrantyId}
      />
    ) : route.screen === 'picture' ? (
      <PhotoForm {...screen} key={`picture ${route.id}`} entry={entry} picture />
    ) : route.screen === 'link' ? (
      <LinkScreen {...screen} key={route.linkId} entry={entry} linkId={route.linkId} />
    ) : route.screen === 'deadline' ? (
      <DeadlineScreen
        {...screen}
        key={`deadline ${String(route.entryId)}`}
        entry={entry}
        deadlineId={route.entryId}
        today={today}
      />
    ) : route.screen === 'payment' ? (
      <PaymentScreen
        {...screen}
        key={`payment ${String(route.entryId)}`}
        entry={entry}
        paymentId={route.entryId}
        today={today}
      />
    ) : route.screen === 'history' ? (
      <HistoryScreen
        {...screen}
        key={`history ${route.entryId}`}
        entry={entry}
        entryId={route.entryId}
        today={today}
      />
    ) : route.screen === 'purchase' ? (
      <PurchaseScreen
        {...screen}
        key={`purchase ${route.entryId}`}
        entry={entry}
        purchaseId={route.entryId}
        today={today}
      />
    ) : route.screen === 'stock' ? (
      <StockScreen
        {...screen}
        key={`stock ${route.entryId}`}
        entry={entry}
        stockId={route.entryId}
        today={today}
      />
    ) : route.screen === 'care' ? (
      <CareTaskScreen
        {...screen}
        key={`care ${String(route.entryId)}`}
        entry={entry}
        taskId={route.entryId}
        today={today}
      />
    ) : route.screen === 'care-record' ? (
      <CareRecordScreen
        {...screen}
        key={`care-record ${route.entryId}`}
        entry={entry}
        recordId={route.entryId}
        today={today}
      />
    ) : route.screen === 'fill' ? (
      <FillScreen
        {...screen}
        key={`fill ${route.entryId}`}
        entry={entry}
        fillId={route.entryId}
        today={today}
      />
    ) : route.screen === 'vehicle' ? (
      <VehicleScreen {...screen} key={`vehicle ${route.id}`} entry={entry} />
    ) : route.screen === 'lot' ? (
      <LotScreen
        {...screen}
        key={`lot ${String(route.entryId)}`}
        entry={entry}
        lotId={route.entryId}
        today={today}
      />
    ) : route.screen === 'new-trade' ? (
      <NewTradeScreen
        {...screen}
        key={`new-trade ${route.lotId}`}
        entry={entry}
        lotId={route.lotId}
        today={today}
      />
    ) : route.screen === 'plan' ? (
      <PlanScreen
        {...screen}
        key={`plan ${route.lotId}`}
        entry={entry}
        lotId={route.lotId}
        today={today}
      />
    ) : route.screen === 'asked' ? (
      <AskedScreen
        {...screen}
        key={`asked ${route.on}`}
        entry={entry}
        on={route.on}
        today={today}
      />
    ) : route.screen === 'trade' ? (
      <TradeScreen
        {...screen}
        key={`trade ${route.entryId}`}
        entry={entry}
        tradeId={route.entryId}
        today={today}
      />
    ) : route.screen === 'split' ? (
      <SplitScreen {...screen} key={`split ${route.id}`} entry={entry} today={today} />
    ) : route.screen === 'stock-split' ? (
      <StockSplitScreen
        {...screen}
        key={`stock-split ${String(route.entryId)}`}
        entry={entry}
        splitId={route.entryId}
        today={today}
      />
    ) : route.screen === 'quote' ? (
      <QuoteScreen
        {...screen}
        key={`quote ${String(route.entryId)}`}
        entry={entry}
        on={route.entryId}
        today={today}
      />
    ) : route.screen === 'dividend' ? (
      <DividendScreen
        {...screen}
        key={`dividend ${String(route.entryId)}`}
        entry={entry}
        recordId={route.entryId}
        today={today}
      />
    ) : route.screen === 'benefit' ? (
      <BenefitScreen
        {...screen}
        key={`benefit ${String(route.entryId)}`}
        entry={entry}
        benefitId={route.entryId}
        today={today}
      />
    ) : route.screen === 'rate' ? (
      <BondRateScreen {...screen} key={`rate ${route.id}`} entry={entry} today={today} />
    ) : route.screen === 'profile' ? (
      <ProfileScreen {...screen} key={`profile ${route.id}`} entry={entry} today={today} />
    ) : null;
  const detail = form ? (
    <EditGate key={path} state={state} entry={entry} navigation={navigation}>
      {form}
    </EditGate>
  ) : route.screen === 'product' ? (
    <ProductScreen
      {...screen}
      key={route.id}
      writable={screen.writable && !viewOnly}
      entry={entry}
      today={today}
      onGone={() => {
        navigation.goTo(top, { replace: true });
      }}
      arrived={arrival && state.movedIds.get(arrival.from) === route.id ? arrival.text : null}
      onMoved={(text) => {
        setArrival({ from: route.id, text });
      }}
      onRemoved={({ product }) => {
        navigation.goTo(top, { replace: true });
        setNotice(
          `「${calledName(product)}」を消しました。30 日の間は、設定の「消したもの」から戻せます。`,
        );
      }}
    />
  ) : route.screen === 'car-log' ? (
    <CarLogLoader
      {...screen}
      key={`car-log ${route.id}`}
      entry={entry}
      today={today}
      canEdit={screen.writable && !viewOnly}
      view={carLogView}
      onView={setCarLogView}
    />
  ) : route.screen === 'document' ? (
    <DocumentScreen
      {...screen}
      key={route.documentId}
      entry={entry}
      viewOnly={viewOnly}
      documentId={route.documentId}
    />
  ) : route.screen === 'stale-assets' ? (
    <StaleAssetsScreen {...screen} key="stale-assets" today={today} />
  ) : route.screen === 'dividends' ? (
    <DividendPlanScreen {...screen} key="dividends" today={today} search={assetSearch} />
  ) : route.screen === 'yields' ? (
    <YieldScreen {...screen} key="yields" today={today} search={assetSearch} />
  ) : route.screen === 'high-dividends' ? (
    <HighDividendScreen {...screen} key="high-dividends" today={today} search={assetSearch} />
  ) : route.screen === 'new' && !isSheet ? (
    <ProductForm
      {...screen}
      key="new"
      entry={null}
      today={today}
      isNew
      kind={fixedKind ?? newKind}
      onKind={(chosen) => {
        if (fixedKind === null) setNewKind(chosen);
        else navigation.goBack(top);
      }}
      onAdded={(added, id) => {
        // 絞ったままだと、いま登録したものが見えない
        if (added !== kind) setKind(null);
        setUnchecked(false);
        setQuery('');
        const saved = screen.library.state().entries.find((found) => found.id === id);
        const keeps = keeperOf({ filter: {}, query: assetQuery });
        if (!saved || !hasLotOf(saved.product, [], keeps)) setAssetQuery('');
      }}
    />
  ) : null;

  const Pane = wide ? 'section' : 'main';
  // 端末を回して幅が替わっても、入力の途中の画面を作り直さない
  return (
    <div className="panes">
      {(wide || !detail) && (
        <Pane
          key="list"
          className="list-pane"
          aria-label={wide ? (topName === 'money' ? 'お金の一覧' : '記録の一覧') : undefined}
        >
          {list}
        </Pane>
      )}
      {isSheet && (
        <KindChoice
          key="kinds"
          Sheet={navigation.Sheet}
          onBack={() => {
            navigation.goBack(top);
          }}
          onChoose={(chosen) => {
            navigation.slideTo(() => {
              setNewKind(chosen);
            });
          }}
        />
      )}
      {(wide || detail) && (
        <div key="detail" className="detail-pane">
          {!wide && bars}
          {detail ? (
            <ScreenBoundary
              path={path}
              isRecord={selected !== null}
              onBack={() => {
                navigation.goBack(top);
              }}
            >
              {detail}
            </ScreenBoundary>
          ) : (
            <main className="column screen">
              {items.length > 0 && <p className="aside">記録を選ぶと、ここに出ます。</p>}
            </main>
          )}
        </div>
      )}
    </div>
  );
}
