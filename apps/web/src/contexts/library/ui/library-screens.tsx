import {
  type ComponentProps,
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
import type { AssetSearch } from './asset-filter.tsx';
import type { CarLogView } from './car-log.tsx';
import { DeadlinesPane } from './deadlines.tsx';
import { ListPane, type Picked } from './list.tsx';
import { calledName, type Delivery, vaultName } from './messages.ts';
import { keepMoneyChoice, loadMoneyChoice } from './money-choice.ts';
import { KindChoice } from './kind-choice.tsx';
import {
  DEADLINES_PATH,
  HAS_MODAL,
  isMoneyRoute,
  LIST_PATH,
  MONEY_PATH,
  productPath,
  type Navigation,
  type Route,
  routeOf,
  type TopPath,
  topScreen,
} from './navigation.ts';
import { BackBar, Heading } from './parts.tsx';
import type { DetailScreen } from './record-screens.tsx';
import { LateScreen } from './late-screen.tsx';
import { LATE_DETAIL, LATE_MONEY, LATE_MONEY_DETAIL, LATE_PAGE } from './late-screens.ts';
import { ScreenBoundary } from './screen-boundary.tsx';
import type { TopPaneProps } from './top-pane.tsx';
import { useToday } from './use-today.ts';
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
  const route: Route = routeOf(path) ?? { screen: topScreen(top) };
  const isMoney = isMoneyRoute(route);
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
  if (route.screen === 'deleted' || route.screen === 'export' || route.screen === 'unsent') {
    return (
      <>
        {bars}
        <ScreenBoundary
          place="screen"
          path={path}
          onBack={() => {
            navigation.goBack(top);
          }}
        >
          <LateScreen
            late={LATE_PAGE}
            props={{ route, screen, exportScreen }}
            head={
              <BackBar
                onBack={() => {
                  navigation.goBack(route.screen === 'unsent' ? DEADLINES_PATH : '/settings');
                }}
              />
            }
          />
        </ScreenBoundary>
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
      <LateScreen
        key="money"
        late={LATE_MONEY}
        props={{
          ...pane,
          ...{ shown: inVault(items), today, search: assetSearch, choice: money },
          Sheet: narrow && HAS_MODAL ? navigation.Sheet : undefined,
          onChoice: (choice) => {
            setMoney(choice);
            keepMoneyChoice(choice);
          },
        }}
        isPane
        head={
          <>
            <header className="list-header">
              <Heading className="top-title">お金</Heading>
            </header>
            {pane.bars}
          </>
        }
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
  const viewOnly = holder?.canChange === false;
  const given: ComponentProps<typeof DetailScreen>['given'] = {
    ...{ screen, entry, today, viewOnly },
    carLog: { view: carLogView, onView: setCarLogView },
    product: {
      onGone: () => {
        navigation.goTo(top, { replace: true });
      },
      arrived:
        arrival && selected !== null && state.movedIds.get(arrival.from) === selected
          ? arrival.text
          : null,
      onMoved: (text) => {
        if (selected !== null) setArrival({ from: selected, text });
      },
      onRemoved: ({ product }) => {
        navigation.goTo(top, { replace: true });
        setNotice(
          `「${calledName(product)}」を消しました。30 日の間は、設定の「消したもの」から戻せます。`,
        );
      },
    },
    adding: {
      kind: fixedKind ?? newKind,
      onKind: (chosen) => {
        if (fixedKind === null) setNewKind(chosen);
        else navigation.goBack(top);
      },
      onAdded: (added, id) => {
        // 絞ったままだと、いま登録したものが見えない
        if (added !== kind) setKind(null);
        setUnchecked(false);
        setQuery('');
        const saved = screen.library.state().entries.find((found) => found.id === id);
        const keeps = keeperOf({ filter: {}, query: assetQuery });
        if (!saved || !hasLotOf(saved.product, [], keeps)) setAssetQuery('');
      },
    },
  };
  const detailHead = (
    <BackBar
      onBack={() => {
        navigation.goBack(
          selected !== null && path !== productPath(selected)
            ? productPath(selected)
            : path.startsWith(`${MONEY_PATH}/`)
              ? MONEY_PATH
              : top,
        );
      }}
    />
  );
  // 塊ごとに key を替える。片方を読めなかったことを、もう片方に持ち越さない
  const detail =
    route.screen === 'deadlines' ||
    route.screen === 'list' ||
    route.screen === 'money' ||
    isSheet ? null : isMoney ? (
      <LateScreen
        key="money"
        late={LATE_MONEY_DETAIL}
        props={{ route, given: { screen, today, search: assetSearch } }}
        head={detailHead}
      />
    ) : (
      <LateScreen
        key="record"
        late={LATE_DETAIL}
        props={{ path, route, given }}
        head={detailHead}
      />
    );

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
          {/* 一覧を描けなくても、横に開いた記録と、下のメニューは使える */}
          <ScreenBoundary place="top" path={top} bars={pane.bars}>
            {list}
          </ScreenBoundary>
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
              place={selected === null ? 'screen' : 'record'}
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
