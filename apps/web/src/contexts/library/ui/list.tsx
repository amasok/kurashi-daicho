import { type ReactNode, useEffect, useRef } from 'react';
import { groupByPurchase, type ListItem } from '../application/lists.ts';
import type { ListOrder } from '../application/ports.ts';
import { isDisposed, isUnchecked, type LibraryState } from '../application/state.ts';
import { ProductImage } from './jpeg.tsx';
import type { ScreenProps } from './library-screens.tsx';
import {
  agentName,
  calledName,
  dateText,
  type Delivery,
  modelTitle,
  ORDER_NAMES,
  productTitle,
} from './messages.ts';
import { DISPOSED_PATH, type Navigation, productPath } from './navigation.ts';
import { BackBar, Heading, Stamp } from './parts.tsx';
import { Icon, ProductPicture } from './pictures.tsx';
import { WaitingMark } from './waiting.tsx';

/** 一覧 */
export function ListPane({
  library,
  state,
  navigation,
  writable,
  delivery,
  items,
  disposed,
  selected,
  bars,
  online,
  notice,
  unchecked,
  onUnchecked,
}: ScreenProps & {
  /** 期限が近い順 */
  items: readonly ListItem[];
  /** 手放したものの数 */
  disposed: number;
  /** 横に開いている製品 */
  selected: string | null;
  bars: ReactNode;
  online: boolean;
  notice: string | null;
  /** 「確かめるもの」だけに絞っている */
  unchecked: boolean;
  onUnchecked: (unchecked: boolean) => void;
}) {
  const { Link, goTo } = navigation;
  const register = () => {
    if (writable) goTo('/products/new');
  };
  // 受け取り終わるまでは、製品がないとは言えない
  const empty = state.complete && items.length === 0;
  const [nearest] = items;
  const waiting = items.filter(({ entry }) => isUnchecked(entry));
  // すべて確かめ終わったら、絞るのをやめる
  const narrowed = unchecked && waiting.length > 0;
  const shown = narrowed ? waiting : items;
  return (
    <>
      <header className="list-header">
        <span className="brand">トリセツ</span>
        {items.length + disposed > 0 && (
          <Link to="/search" className="icon-link" aria-label="さがす">
            <Icon name="search" size={26} />
          </Link>
        )}
        <button
          type="button"
          className="button button-main button-small"
          aria-disabled={!writable}
          onClick={register}
        >
          <Icon name="add" size={20} />
          登録
        </button>
      </header>
      {bars}
      {nearest?.warranty?.phase === 'expiring' && (
        <Link to="/deadlines" className="soon">
          <Soon item={nearest} />
        </Link>
      )}
      <div className="list">
        <div role="status">{notice && <p className="note">{notice}</p>}</div>
        <Receiving
          state={state}
          online={online}
          onRetry={() => {
            void library.sync({ resend: true });
          }}
        />
        <div className={empty ? 'empty' : undefined}>
          {empty && <ProductPicture name="炊飯器" width={150} />}
          {/* 読み込み終わって「空」に替わっても、見出しは同じものを使い、フォーカスを動かさない */}
          <Heading className={empty ? 'heading' : 'visually-hidden'}>
            {empty && disposed > 0 ? (
              'いま使っているものはありません'
            ) : empty ? (
              <>
                最近買ったものから
                <br />
                入れてみましょう
              </>
            ) : (
              '一覧'
            )}
          </Heading>
        </div>
        {empty ? (
          <>
            <button
              type="button"
              className="button button-main"
              aria-disabled={!writable}
              onClick={register}
            >
              <Icon name="add" />
              自分で登録する
            </button>
            <p className="aside">名前だけでも登録できます。型番や保証は、あとから足せます。</p>
          </>
        ) : (
          <>
            {items.length > 0 && (
              <div className="orders">
                <Orders
                  order={state.order}
                  onChoose={(order) => {
                    library.arrange(order);
                  }}
                />
                {waiting.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={narrowed}
                    onClick={() => {
                      onUnchecked(!narrowed);
                    }}
                  >
                    確かめるもの {waiting.length} 件
                  </button>
                )}
              </div>
            )}
            {state.order === 'deadline' ? (
              <Items items={shown} selected={selected} delivery={delivery} Link={Link} />
            ) : (
              groupByPurchase(shown).map(({ year, items: bought }) => (
                <section key={year} className="year">
                  <h2>
                    {year === null ? '購入日なし' : `${String(year)}年`}{' '}
                    <span>{bought.length} 件</span>
                  </h2>
                  <Items items={bought} selected={selected} delivery={delivery} Link={Link} />
                </section>
              ))
            )}
          </>
        )}
        {disposed > 0 && (
          <Link to={DISPOSED_PATH} className="more">
            手放したもの {disposed} 件
            <Icon name="forward" size={20} />
          </Link>
        )}
      </div>
    </>
  );
}

function Orders({ order, onChoose }: { order: ListOrder; onChoose: (order: ListOrder) => void }) {
  return (
    <fieldset className="orders">
      <legend className="visually-hidden">並び</legend>
      {(['deadline', 'purchase'] as const).map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === order}
          onClick={() => {
            onChoose(option);
          }}
        >
          {ORDER_NAMES[option]}
        </button>
      ))}
    </fieldset>
  );
}

/** 手放したもの。いつでも、製品の画面から一覧に戻せる */
export function DisposedPane({
  items,
  complete,
  selected,
  delivery,
  navigation,
  bars,
}: {
  items: readonly ListItem[];
  /** 受け取り終わった */
  complete: boolean;
  selected: string | null;
  delivery: Delivery;
  navigation: Navigation;
  bars: ReactNode;
}) {
  return (
    <>
      <BackBar
        title={<Heading>手放したもの</Heading>}
        onBack={() => {
          navigation.goBack('/');
        }}
      />
      {bars}
      <div className="list">
        <p className="aside">消えることはありません。製品を開くと、一覧に戻せます。</p>
        {items.length === 0 && complete && <p className="note">いまは何もありません。</p>}
        <Items items={items} selected={selected} delivery={delivery} Link={navigation.Link} />
      </div>
    </>
  );
}

/** さがす。打った言葉は、端末にもサーバーにも残さない */
export function SearchPane({
  query,
  onQuery,
  found,
  settled,
  selected,
  delivery,
  navigation,
  bars,
}: {
  query: string;
  onQuery: (query: string) => void;
  found: readonly ListItem[];
  /** いまの言葉で探し終わっている */
  settled: boolean;
  selected: string | null;
  delivery: Delivery;
  navigation: Navigation;
  bars: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  const asked = query.trim() !== '';
  return (
    <>
      <header className="search-header">
        <button
          type="button"
          aria-label="戻る"
          onClick={() => {
            navigation.goBack('/');
          }}
        >
          <Icon name="back" size={26} />
        </button>
        <h1 className="visually-hidden">さがす</h1>
        <input
          ref={input}
          type="search"
          aria-label="さがす"
          autoComplete="off"
          enterKeyHint="search"
          value={query}
          onChange={({ target }) => {
            onQuery(target.value);
          }}
        />
      </header>
      {bars}
      <div className="list">
        <p role="status" className="aside">
          {asked && settled && `${String(found.length)} 件`}
        </p>
        <Items items={found} selected={selected} delivery={delivery} Link={navigation.Link} />
        <p className="aside">見つからないときは、型番やメモの一部でもさがせます。</p>
      </div>
    </>
  );
}

function Items({
  items,
  selected,
  delivery,
  Link,
}: {
  items: readonly ListItem[];
  selected: string | null;
  delivery: Delivery;
  Link: Navigation['Link'];
}) {
  return (
    <ul className="items">
      {items.map(({ entry, entry: { id, product, waiting }, warranty }) => (
        <li key={id}>
          <Link to={productPath(id)} aria-current={id === selected ? 'page' : undefined}>
            <ProductImage product={product} width={58} />
            <span className="item-text">
              <strong>{productTitle(product)}</strong>
              <span>
                {product.nickname !== undefined
                  ? modelTitle(product)
                  : (product.maker ??
                    (product.purchasedOn && `${dateText(product.purchasedOn)}購入`))}
              </span>
              {isDisposed(entry) && product.disposedOn && (
                <span className="disposed">{dateText(product.disposedOn)}に手放した</span>
              )}
              {warranty && (
                <span data-phase={warranty.phase}>
                  {warranty.phase === 'expired'
                    ? '保証は終了'
                    : `保証 ${dateText(warranty.expiresOn)}まで`}
                </span>
              )}
              {isUnchecked(entry) && product.agent && (
                <span className="unchecked">
                  {agentName(product.agent)} が登録。確かめてください
                </span>
              )}
              <WaitingMark waiting={waiting} delivery={delivery} />
            </span>
            <Icon name="forward" size={20} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** 「もうすぐ切れます」の帯の中身 */
export function Soon({ item: { entry, warranty } }: { item: ListItem }) {
  return (
    <>
      <ProductImage product={entry.product} width={76} />
      <span className="item-text">
        <strong>
          {calledName(entry.product)}の保証が
          <br />
          もうすぐ切れます
        </strong>
        <span>点検するなら今のうちに</span>
      </span>
      {warranty && <Stamp state={warranty} size="small" />}
    </>
  );
}

/** 受け取りの様子と、読めなかったもの */
function Receiving({
  state: { status, complete, receiving, problem, unread, storageFailed },
  online,
  onRetry,
}: {
  state: LibraryState;
  online: boolean;
  onRetry: () => void;
}) {
  const failed = online && !receiving && problem !== null;
  return (
    <>
      <div role="status">
        {status === 'opening' || (!complete && receiving) ? (
          <p className="aside">読み込んでいます。</p>
        ) : failed ? (
          <p className="text">
            {complete ? '新しい内容を確かめられませんでした。' : 'まだ読み込めていません。'}
          </p>
        ) : (
          !complete && !online && <p className="text">つながると、登録した製品が出ます。</p>
        )}
      </div>
      {failed && (
        <button type="button" className="button" onClick={onRetry}>
          もう一度確かめる
        </button>
      )}
      <div role="status">
        {unread > 0 && (
          <p className="note">
            読めない変更が {unread} 件あります。アプリを新しくすると、読めることがあります。
          </p>
        )}
        {storageFailed && (
          <p className="note">
            この端末に書き込めません。電波がない所では、見られない製品や、保存できない変更があります。アプリを新しくし、空き容量を確かめてから、開き直してください。
          </p>
        )}
      </div>
    </>
  );
}
