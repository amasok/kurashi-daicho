import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import {
  conditionsOf,
  FILTER_FIELDS,
  type FilterChoice,
  filterChoice,
  isNarrowed,
  keeperOf,
  type Narrowing,
  toggled,
} from '../application/asset-filter.ts';
import type { Library } from '../application/library.ts';
import type { AssetFilter } from '../application/ports.ts';
import type { LibraryState } from '../application/state.ts';
import type { Navigation } from './navigation.ts';
import { Heading } from './parts.tsx';
import { Icon } from './pictures.tsx';

/** 資産を探す言葉。端末にもサーバーにも残さない。「お金」と、配当の画面で同じものを使う */
export interface AssetSearch {
  readonly query: string;
  /** `query` に遅れて追いつく。数が多いときも、打つのを待たせない */
  readonly searched: string;
  readonly onQuery: (query: string) => void;
}

/** 資産をしぼる条件と、その替え方 */
export function useNarrowing(
  library: Pick<Library, 'prefer'>,
  { entries, assetFilter }: Pick<LibraryState, 'entries' | 'assetFilter'>,
  { searched, onQuery }: AssetSearch,
) {
  const { fields, chosen } = useMemo(
    () => filterChoice({ entries, assetFilter }),
    [entries, assetFilter],
  );
  const narrowing = useMemo(
    (): Narrowing => ({ filter: chosen, query: searched }),
    [chosen, searched],
  );
  const keeps = useMemo(() => keeperOf(narrowing), [narrowing]);
  const onFilter = (filter: AssetFilter) => {
    library.prefer({ assetFilter: filter });
  };
  return {
    ...{ fields, narrowing, keeps, onFilter, onQuery },
    isNarrowed: isNarrowed(narrowing),
    clear: () => {
      onFilter({});
      onQuery('');
    },
  };
}
export type AssetNarrowing = ReturnType<typeof useNarrowing>;

/** 検索の欄と「しぼる」。狭い画面ではシートを、広い画面では、すぐ下に条件を開く */
export function AssetFind({
  search: { query, onQuery },
  narrowed: { fields, narrowing, onFilter },
  count,
  Sheet,
}: {
  search: AssetSearch;
  narrowed: AssetNarrowing;
  /** いま当てはまる銘柄の数 */
  count: number;
  Sheet: Navigation['Sheet'] | undefined;
}) {
  const [isOpen, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const isShown = isOpen && fields.length > 0;
  const isSheet = isShown && Sheet !== undefined;
  const wasSheet = useRef(false);
  // シートを閉じたら、開いたボタンへ戻す
  useEffect(() => {
    if (wasSheet.current && !isShown) opener.current?.focus({ preventScroll: true });
    wasSheet.current = isSheet;
  }, [isSheet, isShown]);
  const set = conditionsOf(narrowing.filter).length;
  const conditions = <Conditions {...{ fields, chosen: narrowing.filter, onFilter }} />;
  return (
    <div className="asset-find">
      <div className="find">
        <Icon name="search" />
        <input
          type="search"
          aria-label="資産を探す"
          placeholder="名前・口座など"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          value={query}
          onChange={({ target }) => {
            onQuery(target.value);
          }}
        />
      </div>
      {fields.length > 0 && (
        <button
          ref={opener}
          type="button"
          className="button button-small"
          aria-expanded={isShown}
          aria-haspopup={Sheet ? 'dialog' : undefined}
          onClick={() => {
            setOpen(!isOpen);
          }}
        >
          しぼる
          {set > 0 && (
            <span>
              {set}
              <span className="visually-hidden"> つ選んでいます</span>
            </span>
          )}
        </button>
      )}
      {isShown &&
        (Sheet ? (
          <Sheet
            title={<Heading>しぼる条件</Heading>}
            label="しぼる条件"
            closeText="閉じる"
            onClose={() => {
              setOpen(false);
            }}
          >
            {conditions}
            <p role="status" className="aside">
              いまの条件に当てはまるのは {count} 銘柄です。
            </p>
          </Sheet>
        ) : (
          <div className="filter-panel" role="group" aria-label="しぼる条件">
            {conditions}
          </div>
        ))}
    </div>
  );
}

function Conditions({ fields, chosen, onFilter }: FilterChoice & Pick<AssetNarrowing, 'onFilter'>) {
  const isEmpty = conditionsOf(chosen).length === 0;
  return (
    <>
      <p className="aside">同じ欄で 2 つ以上選ぶと、どれかに当てはまるものを出します。</p>
      {fields.map(({ field, options }) => (
        <fieldset key={field} className="chips">
          <legend>{FILTER_FIELDS[field]}</legend>
          {options.map(({ value, text }) => (
            <label key={value}>
              <input
                type="checkbox"
                checked={chosen[field]?.includes(value) ?? false}
                onChange={({ target }) => {
                  onFilter(toggled(chosen, field, value, target.checked));
                }}
              />
              <span>{text}</span>
            </label>
          ))}
        </fieldset>
      ))}
      {/* 押しても消さない。フォーカスを失わせないため */}
      <button
        type="button"
        className="button button-text"
        aria-disabled={isEmpty}
        onClick={() => {
          if (!isEmpty) onFilter({});
        }}
      >
        選んだ条件をすべて外す
      </button>
    </>
  );
}

/** いま付いている条件。押すと 1 つずつ外せる。付いていなければ、場所を取らない */
export function ActiveConditions({
  narrowed: { narrowing, isNarrowed, onFilter, onQuery, clear },
  text,
  place,
}: {
  narrowed: AssetNarrowing;
  /** しぼっていることを伝える文 */
  text: string;
  /** 押したものは消えるので、フォーカスをここへ移す */
  place?: RefObject<HTMLDivElement | null>;
}) {
  const own = useRef<HTMLDivElement>(null);
  const box = place ?? own;
  const { filter, query } = narrowing;
  const conditions = conditionsOf(filter);
  const word = query.trim();
  const removing = (remove: () => void) => () => {
    box.current?.focus({ preventScroll: true });
    remove();
  };
  return (
    <div
      ref={box}
      tabIndex={-1}
      className="active-conditions"
      role="group"
      aria-label="いまの条件"
      data-empty={!isNarrowed}
    >
      <p role="status">{isNarrowed && text}</p>
      {isNarrowed && (
        <div className="orders">
          {conditions.map(({ field, value }) => (
            <Condition
              key={`${field} ${value}`}
              text={value}
              onRemove={removing(() => {
                onFilter(toggled(filter, field, value, false));
              })}
            />
          ))}
          {word !== '' && (
            <Condition
              text={`「${word}」`}
              onRemove={removing(() => {
                onQuery('');
              })}
            />
          )}
          {conditions.length + (word === '' ? 0 : 1) > 1 && (
            <button type="button" className="clear" onClick={removing(clear)}>
              すべて外す
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Condition({ text, onRemove }: { text: string; onRemove: () => void }) {
  return (
    <button type="button" onClick={onRemove}>
      <span>{text}</span>
      <span aria-hidden="true">×</span>
      <span className="visually-hidden">を外す</span>
    </button>
  );
}
