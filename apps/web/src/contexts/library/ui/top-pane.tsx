import { type ReactNode, useEffect, useRef } from 'react';
import type { ListItem } from '../application/lists.ts';
import type { LibraryState, ProductEntry } from '../application/state.ts';
import { VaultFilter } from './filters.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { Items } from './list.tsx';
import { NEW_RECORD_PATH } from './navigation.ts';
import { Heading } from './parts.tsx';
import { Icon, ProductPicture } from './pictures.tsx';

/** 期限・一覧・お金の、どれにも渡すもの */
export interface TopPaneProps extends ScreenProps {
  /** すべての保管庫の、使っているもの */
  readonly items: readonly ListItem[];
  /** すべての保管庫の、手放したものと、解約済みの契約 */
  readonly disposed: readonly ListItem[];
  /** 横に開いている記録 */
  readonly selected: string | null;
  /** 保管庫が 1 つだけなら undefined */
  readonly vaultNameOf: (entry: ProductEntry) => string | undefined;
  /** つながりなどの知らせ */
  readonly bars: ReactNode;
  /** この画面に戻ったときに伝えること */
  readonly notice: string | null;
  /** 打った言葉は、端末にもサーバーにも残さない */
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly found: readonly ListItem[];
  /** いまの言葉で探し終わっている */
  readonly settled: boolean;
  /** 登録する種類を選ぶシートを、上に重ねている */
  readonly choosing: boolean;
}

/** 期限と一覧の枠。見出し・登録・検索と、保管庫の切り替え。言葉が入っている間は、見つかったものだけを出す */
export function TopPane({
  title,
  pane: {
    library,
    state,
    navigation,
    writable,
    delivery,
    online,
    items,
    disposed,
    selected,
    vaultNameOf,
    bars,
    notice,
    query,
    onQuery,
    found,
    settled,
    choosing,
  },
  children,
}: {
  title: ReactNode;
  pane: TopPaneProps;
  children: ReactNode;
}) {
  const result = useRef<HTMLParagraphElement>(null);
  const last = useRef(notice);
  // まとめて移す枠は、終わると消えるので、フォーカスを結果へ移す。画面を開いたときは、見出しに置く
  useEffect(() => {
    if (notice !== null && notice !== last.current) result.current?.focus();
    last.current = notice;
  }, [notice]);
  const opener = useRef<HTMLButtonElement>(null);
  const wasChoosing = useRef(choosing);
  // シートを閉じたら、開いたボタンへ戻す
  useEffect(() => {
    if (wasChoosing.current && !choosing) opener.current?.focus({ preventScroll: true });
    wasChoosing.current = choosing;
  }, [choosing]);
  const register = () => {
    if (writable) navigation.goTo(NEW_RECORD_PATH);
  };
  const hasAny = items.length + disposed.length > 0;
  return (
    <>
      <header className="list-header">
        <Heading className="top-title">{title}</Heading>
        <button
          ref={opener}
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
      {hasAny && (
        <div className="find">
          <Icon name="search" />
          <input
            type="search"
            aria-label="探す"
            placeholder="名前・書類・メモで探す"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            value={query}
            onChange={({ target }) => {
              onQuery(target.value);
            }}
          />
        </div>
      )}
      <div className="notices">
        <div role="status">
          {notice && (
            <p ref={result} tabIndex={-1} className="note">
              {notice}
            </p>
          )}
        </div>
        <Receiving
          state={state}
          online={online}
          onRetry={() => {
            void library.sync({ resend: true });
          }}
        />
      </div>
      {hasAny && query.trim() !== '' ? (
        <section className="list" aria-label="見つかったもの">
          <div role="status">
            {settled && (
              <h2>
                {found.length > 0 ? `${String(found.length)} 件見つかりました` : '見つかりません'}
              </h2>
            )}
          </div>
          <Items
            items={found}
            selected={selected}
            vaultNameOf={vaultNameOf}
            delivery={delivery}
            Link={navigation.Link}
          />
          {settled && found.length === 0 && (
            <p className="aside">名前、メーカー、設置場所、書類、メモの言葉で探せます。</p>
          )}
        </section>
      ) : (
        <>
          {/* 受け取り終わるまでは、記録がないとは言えない */}
          {items.length === 0 && state.complete && (
            <Empty hasDisposed={disposed.length > 0} writable={writable} onRegister={register} />
          )}
          {hasAny && (
            <>
              <VaultFilter
                state={state}
                items={items}
                onChoose={(shownVault) => {
                  library.prefer({ shownVault });
                }}
              />
              {children}
            </>
          )}
        </>
      )}
    </>
  );
}

function Empty({
  hasDisposed,
  writable,
  onRegister,
}: {
  hasDisposed: boolean;
  writable: boolean;
  onRegister: () => void;
}) {
  return (
    <div className="list">
      <div className="empty">
        <ProductPicture name="炊飯器" width={150} />
        <h2 className="heading">
          {hasDisposed ? (
            'いま使っているものはありません'
          ) : (
            <>
              最近買ったものから
              <br />
              入れてみましょう
            </>
          )}
        </h2>
      </div>
      <button
        type="button"
        className="button button-main"
        aria-disabled={!writable}
        onClick={onRegister}
      >
        <Icon name="add" />
        自分で登録する
      </button>
      <p className="aside">
        名前だけでも登録できます。車や家、契約、免許の期限も入れられます。くわしいことは、あとから足せます。
      </p>
    </div>
  );
}

/** 受け取りの様子と、読めなかったもの */
export function Receiving({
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
          <p className="aside loading">
            <span className="spinner" aria-hidden="true" />
            読み込んでいます。
          </p>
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
