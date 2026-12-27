import {
  type ComponentType,
  type ReactNode,
  useDeferredValue,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Bytes } from '@torisetsu/crypto';
import type { Library } from '../application/library.ts';
import { listDisposed, listProducts, search } from '../application/lists.ts';
import { isUnchecked, type LibraryState } from '../application/state.ts';
import { DeadlineScreen } from './deadline-form.tsx';
import { DeadlinesScreen } from './deadlines.tsx';
import { DeletedScreen } from './deleted.tsx';
import { DocumentScreen } from './document.tsx';
import { ExportScreen } from './export.tsx';
import { HistoryScreen } from './history-form.tsx';
import { LinkScreen } from './link.tsx';
import { DisposedPane, ListPane, SearchPane } from './list.tsx';
import { calledName, type Delivery } from './messages.ts';
import { type Navigation, routeOf } from './navigation.ts';
import { OverlapScreen } from './overlap.tsx';
import { Heading } from './parts.tsx';
import { PaymentScreen } from './payment-form.tsx';
import { PhotoForm } from './photo-form.tsx';
import { ProductForm } from './product-form.tsx';
import { ProductScreen } from './product.tsx';
import { useToday } from './use-today.ts';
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
const useWide = () =>
  useSyncExternalStore(
    (listener) => {
      WIDE.addEventListener('change', listener);
      return () => {
        WIDE.removeEventListener('change', listener);
      };
    },
    () => WIDE.matches,
  );

/** 製品の画面。場所 (path) から選ぶ */
export function LibraryScreens({
  path,
  bars,
  ...screen
}: ScreenProps & {
  path: string;
  /** つながりなどの知らせ */
  bars: ReactNode;
}) {
  const { state, navigation } = screen;
  const route = routeOf(path) ?? { screen: 'list' };
  const wide = useWide();
  const today = useToday();
  const [query, setQuery] = useState('');
  const [pane, setPane] = useState<'list' | 'search' | 'disposed'>('list');
  /** 製品を開いて戻っても、「確かめるもの」に絞ったままにする */
  const [unchecked, setUnchecked] = useState(false);
  /** 一覧に戻ったときに伝えること。一覧から離れたら消す */
  const [notice, setNotice] = useState<string | null>(null);
  const items = useMemo(() => listProducts(state.entries, today), [state.entries, today]);
  const disposed = useMemo(() => listDisposed(state.entries), [state.entries]);
  // 数が多いときも、打つのを待たせない
  const searched = useDeferredValue(query);
  const found = useMemo(
    () => (searched.trim() === '' ? [] : search([...items, ...disposed], searched)),
    [items, disposed, searched],
  );
  // 製品を開いている間は、その前に見ていたほうを横に残す
  const { screen: shown } = route;
  if ((shown === 'list' || shown === 'search' || shown === 'disposed') && shown !== pane) {
    setPane(shown);
  }
  if (route.screen !== 'list' && notice !== null) setNotice(null);
  // すべて確かめ終わったら、絞るのをやめる。後から 1 つ届いても、勝手に絞り直さない
  if (unchecked && !items.some(({ entry }) => isUnchecked(entry))) setUnchecked(false);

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
  if (route.screen === 'deadlines') {
    return (
      <DeadlinesScreen entries={state.entries} today={today} navigation={navigation} bars={bars} />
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
        <ExportScreen {...screen} />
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
  const list =
    pane === 'list' ? (
      <ListPane
        {...screen}
        items={items}
        disposed={disposed.length}
        selected={selected}
        bars={bars}
        notice={notice}
        unchecked={unchecked}
        onUnchecked={setUnchecked}
      />
    ) : pane === 'disposed' ? (
      <DisposedPane
        items={disposed}
        complete={state.complete}
        selected={selected}
        delivery={screen.delivery}
        navigation={navigation}
        bars={bars}
      />
    ) : (
      <SearchPane
        query={query}
        onQuery={setQuery}
        found={found}
        delivery={screen.delivery}
        settled={query === searched}
        selected={selected}
        navigation={navigation}
        bars={bars}
      />
    );
  const entry = state.entries.find(({ id }) => id === selected) ?? null;
  const detail =
    route.screen === 'product' ? (
      <ProductScreen
        {...screen}
        key={route.id}
        entry={entry}
        today={today}
        onRemoved={({ product }) => {
          navigation.goTo('/', { replace: true });
          setNotice(
            `「${calledName(product)}」を消しました。30 日の間は、設定の「消したもの」から戻せます。`,
          );
        }}
      />
    ) : route.screen === 'edit' ? (
      <ProductForm {...screen} key={`edit ${route.id}`} entry={entry} today={today} />
    ) : route.screen === 'overlap' ? (
      <OverlapScreen {...screen} key={`overlap ${route.id}`} entry={entry} />
    ) : route.screen === 'new-document' ? (
      <PhotoForm {...screen} key={`new-document ${route.id}`} entry={entry} />
    ) : route.screen === 'picture' ? (
      <PhotoForm {...screen} key={`picture ${route.id}`} entry={entry} picture />
    ) : route.screen === 'document' ? (
      <DocumentScreen
        {...screen}
        key={route.documentId}
        entry={entry}
        documentId={route.documentId}
      />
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
      />
    ) : route.screen === 'new' ? (
      <ProductForm {...screen} key="new" entry={null} today={today} isNew />
    ) : null;

  const Pane = wide ? 'section' : 'main';
  // 端末を回して幅が替わっても、入力の途中の画面を作り直さない
  return (
    <div className="panes">
      {(wide || !detail) && (
        <Pane key="list" className="list-pane" aria-label={wide ? '製品の一覧' : undefined}>
          {list}
        </Pane>
      )}
      {(wide || detail) && (
        <div key="detail" className="detail-pane">
          {!wide && bars}
          {detail ?? (
            <main className="column screen">
              {items.length > 0 && <p className="aside">記録を選ぶと、ここに出ます。</p>}
            </main>
          )}
        </div>
      )}
    </div>
  );
}
