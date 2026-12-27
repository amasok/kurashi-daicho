import { type ReactNode, useEffect, useRef } from 'react';
import type { ListItem } from '../application/lists.ts';
import type { LibraryState } from '../application/state.ts';
import type { ScreenProps } from './library-screens.tsx';
import { dateText, type Delivery, productTitle } from './messages.ts';
import { type Navigation, productPath } from './navigation.ts';
import { Heading, Stamp } from './parts.tsx';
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
  selected,
  bars,
  online,
  notice,
}: ScreenProps & {
  items: readonly ListItem[];
  /** 横に開いている製品 */
  selected: string | null;
  bars: ReactNode;
  online: boolean;
  notice: string | null;
}) {
  const { Link, goTo } = navigation;
  const register = () => {
    if (writable) goTo('/products/new');
  };
  // 受け取り終わるまでは、製品がないとは言えない
  const empty = state.complete && items.length === 0;
  const [nearest] = items;
  return (
    <>
      <header className="list-header">
        <span className="brand">トリセツ</span>
        {items.length > 0 && (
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
            void library.sync();
          }}
        />
        <div className={empty ? 'empty' : undefined}>
          {empty && <ProductPicture name="炊飯器" width={150} />}
          {/* 読み込み終わって「空」に替わっても、見出しは同じものを使い、フォーカスを動かさない */}
          <Heading className={empty ? 'heading' : 'visually-hidden'}>
            {empty ? (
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
          <Items items={items} selected={selected} delivery={delivery} Link={Link} />
        )}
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
        <p className="aside">見つからないときは、型番の一部でもさがせます。</p>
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
      {items.map(({ entry: { id, product, waiting }, warranty }) => (
        <li key={id}>
          <Link to={productPath(id)} aria-current={id === selected ? 'page' : undefined}>
            <ProductPicture name={product.name} width={58} />
            <span className="item-text">
              <strong>{productTitle(product)}</strong>
              <span>
                {product.maker ?? (product.purchasedOn && `${dateText(product.purchasedOn)}購入`)}
              </span>
              {warranty && (
                <span data-phase={warranty.phase}>
                  {warranty.phase === 'expired'
                    ? '保証は終了'
                    : `保証 ${dateText(warranty.expiresOn)}まで`}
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
      <ProductPicture name={entry.product.name} width={76} />
      <span className="item-text">
        <strong>
          {entry.product.name}の保証が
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
