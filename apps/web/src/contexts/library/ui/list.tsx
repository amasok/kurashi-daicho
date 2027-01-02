import {
  type CalendarDate,
  DISPOSAL_NAMES,
  disposalOf,
  isKnownHow,
  type Kind,
  kindOf,
  KINDS,
} from '@torisetsu/domain/library';
import { type ReactNode, useEffect, useRef } from 'react';
import {
  filterKinds,
  groupByPurchase,
  isContract,
  isTodo,
  type ListItem,
} from '../application/lists.ts';
import { isOver } from '../application/reminders.ts';
import type { ListOrder } from '../application/ports.ts';
import {
  canMove,
  isDisposed,
  isUnchecked,
  type LibraryState,
  needsCheck,
  type ProductEntry,
  vaultOf,
  writableVaults,
} from '../application/state.ts';
import { Filter } from './filters.tsx';
import { ProductImage } from './jpeg.tsx';
import {
  agentDeed,
  dateText,
  type Delivery,
  modelTitle,
  ORDER_NAMES,
  partingOf,
  productTitle,
  scheduleText,
} from './messages.ts';
import { LateScreen } from './late-screen.tsx';
import { LATE_MOVE } from './late-screens.ts';
import { type Navigation, productPath } from './navigation.ts';
import { Icon } from './pictures.tsx';
import { useNow, useReminders } from './reminders.tsx';
import { TopPane, type TopPaneProps } from './top-pane.tsx';
import { WaitingMark } from './waiting-mark.tsx';

/** 一覧で選べるもの。消したものは、戻してから移す */
const isMovable = (state: Pick<LibraryState, 'vaults'>, entry: ProductEntry): boolean => {
  const vault = vaultOf(state, entry);
  // リマインダーは、知らせる相手が変わるので移せない
  return vault !== undefined && !isTodo(entry) && canMove(entry, vault);
};

/** 一覧。種類と保管庫で絞れる。手放したものと解約済みの契約は、下に分けてまとめる */
export function ListPane({
  shown,
  shownDisposed,
  kind,
  onKind,
  unchecked,
  onUnchecked,
  onNotice,
  picked,
  onPicked,
  ...pane
}: TopPaneProps & {
  /** 選んだ保管庫の、使っているもの。期限が近い順 */
  shown: readonly ListItem[];
  /** 選んだ保管庫の、手放したものと、解約済みの契約 */
  shownDisposed: readonly ListItem[];
  /** 絞っている種類。絞っていなければ null */
  kind: Kind | null;
  onKind: (kind: Kind | null) => void;
  /** 「確かめるもの」だけに絞っている */
  unchecked: boolean;
  onUnchecked: (unchecked: boolean) => void;
  /** 上に出す知らせ */
  onNotice: (text: string | null) => void;
  /** まとめて移すために選んだもの。選んでいなければ null */
  picked: Picked | null;
  onPicked: (picked: Picked | null) => void;
}) {
  const start = useRef<HTMLButtonElement>(null);
  const isReturning = useRef(false);
  useEffect(() => {
    if (picked !== null || !isReturning.current) return;
    isReturning.current = false;
    start.current?.focus();
  }, [picked]);
  const { library, state, selected, vaultNameOf, delivery, navigation } = pane;
  const kinds = filterKinds(pane.items, pane.disposed);
  // 使っていない種類は出さない。1 種類だけなら、絞るものがない
  const chosen = kinds.length > 1 && kind !== null && kinds.includes(kind) ? kind : null;
  const ofKind = (items: readonly ListItem[]) =>
    chosen === null ? items : items.filter(({ entry }) => kindOf(entry.product) === chosen);
  const found = ofKind(shown);
  const toCheck = (items: readonly ListItem[]) =>
    items.filter(({ entry }) => needsCheck(state, entry));
  // 手放したものと解約済みの契約も数える。エージェントが付けた日に、人が気づけるように
  const waiting = toCheck([...found, ...ofKind(shownDisposed)]);
  const listed = unchecked ? toCheck(found) : found;
  const { state: signals } = useReminders();
  const now = useNow();
  /** 済んだ、1 回だけのリマインダー。確かめるものは、畳まずに出す */
  const over = unchecked ? [] : listed.filter(({ entry }) => isOver(entry, signals.done, now));
  const items = over.length > 0 ? listed.filter((item) => !over.includes(item)) : listed;
  const disposed = unchecked ? toCheck(ofKind(shownDisposed)) : ofKind(shownDisposed);
  const canPick =
    writableVaults(state.vaults).length > 1 &&
    [...items, ...disposed].some(({ entry }) => isMovable(state, entry));
  const picking = picked && {
    picked: picked.ids,
    isMovable: (entry: ProductEntry) => isMovable(state, entry),
    onPick: (id: string, isPicked: boolean) => {
      const next = new Set(picked.ids);
      if (isPicked) next.add(id);
      else next.delete(id);
      onPicked({ ...picked, ids: next });
    },
  };
  const rows = { picking, selected, vaultNameOf, delivery, Link: navigation.Link };
  return (
    <TopPane title="一覧" pane={pane}>
      {kinds.length > 1 && (
        <Filter
          label="種類"
          options={[[null, '全部'], ...kinds.map((each) => [each, KINDS[each].name] as const)]}
          chosen={chosen}
          onChoose={onKind}
        />
      )}
      {(waiting.length > 0 || unchecked) && (
        <div className="filter">
          <button
            type="button"
            aria-pressed={unchecked}
            onClick={() => {
              onUnchecked(!unchecked);
            }}
          >
            確かめるもの {waiting.length} 件
          </button>
        </div>
      )}
      {picked && (
        <div className="picking">
          <LateScreen
            late={LATE_MOVE}
            props={{
              library,
              state,
              // 絞って見えなくなったものは、移さない
              entries: [...items, ...disposed].flatMap(({ entry }) =>
                picked.ids.has(entry.id) ? [entry] : [],
              ),
              chosen: picked.to,
              onChoose: (to) => {
                onPicked({ ...picked, to });
              },
              disabled: !pane.writable,
              onMoved: (text, left) => {
                onNotice(text);
                onPicked(left.length > 0 ? { ...picked, ids: new Set(left) } : null);
              },
              onClose: () => {
                isReturning.current = true;
                onPicked(null);
              },
            }}
            head={
              <button
                type="button"
                className="button button-text"
                onClick={() => {
                  isReturning.current = true;
                  onPicked(null);
                }}
              >
                やめる
              </button>
            }
            isPane
          />
        </div>
      )}
      <div className="list">
        {pane.items.length > 0 && (
          <div className="list-count">
            <p role="status" className="aside">
              {items.length} 件
            </p>
            <OrderChoice
              order={state.order}
              onChoose={(order) => {
                library.prefer({ order });
              }}
            />
          </div>
        )}
        {!picked && canPick && (
          <button
            ref={start}
            type="button"
            className="section-action pick-start"
            aria-disabled={!pane.writable}
            onClick={() => {
              if (!pane.writable) return;
              onNotice(null);
              onPicked({ ids: new Set(), to: '' });
            }}
          >
            選んで、別の保管庫へ移す
          </button>
        )}
        {state.order === 'deadline' ? (
          <Items items={items} {...rows} />
        ) : (
          groupByPurchase(items).map(({ year, items: bought }) => (
            <section key={year} className="year">
              <h2>
                {year === null ? '購入日なし' : `${String(year)}年`} <span>{bought.length} 件</span>
              </h2>
              <Items items={bought} {...rows} />
            </section>
          ))
        )}
        {over.length > 0 && (
          <details className="more-fields">
            <summary>済んだリマインダー {over.length} 件</summary>
            <Items items={over} {...rows} />
          </details>
        )}
        {[disposed.filter((item) => !isContract(item)), disposed.filter(isContract)].map(
          ([first, ...others]) => {
            if (!first) return null;
            const { group } = partingOf(first.entry.product);
            return (
              <section key={group} aria-label={group}>
                <h2>{group}</h2>
                <Items items={[first, ...others]} {...rows} />
              </section>
            );
          },
        )}
      </div>
    </TopPane>
  );
}

function OrderChoice({
  order,
  onChoose,
}: {
  order: ListOrder;
  onChoose: (order: ListOrder) => void;
}) {
  return (
    <select
      aria-label="並び"
      className="order-choice"
      value={order}
      onChange={({ target: { value } }) => {
        onChoose(value === 'purchase' ? 'purchase' : 'deadline');
      }}
    >
      {(['deadline', 'purchase'] as const).map((option) => (
        <option key={option} value={option}>
          {ORDER_NAMES[option]}
        </option>
      ))}
    </select>
  );
}

/** 記録の行。押すと詳細へ移る */
export function Items({
  items,
  selected,
  vaultNameOf,
  delivery,
  Link,
  picking = null,
}: {
  items: readonly ListItem[];
  selected: string | null;
  vaultNameOf: TopPaneProps['vaultNameOf'];
  delivery: Delivery;
  Link: Navigation['Link'];
  /** 選んでいる間は、押しても詳細へ移らない */
  picking?: Picking | null;
}) {
  return (
    <ul className="items">
      {items.map(({ entry, entry: { id, product, waiting } }) => (
        <li key={id}>
          <Row {...{ entry, picking, Link }} isSelected={id === selected}>
            <ProductImage product={product} width={46} />
            <span className="item-text">
              <strong>{productTitle(product)}</strong>
              <span>
                {product.schedule && isTodo(entry)
                  ? scheduleText(product.schedule)
                  : product.nickname !== undefined
                    ? modelTitle(product)
                    : (product.maker ??
                      (product.purchasedOn && `${dateText(product.purchasedOn)}購入`))}
              </span>
              <span>
                {[KINDS[kindOf(product)].name, vaultNameOf(entry)].filter(Boolean).join('・')}
              </span>
              {isDisposed(entry) && product.disposedOn && (
                <span className="disposed">{disposedText(product, product.disposedOn)}</span>
              )}
              {isUnchecked(entry) && product.agent && (
                <span className="unchecked">{agentDeed(product.agent)}。確かめてください</span>
              )}
              <WaitingMark waiting={waiting} delivery={delivery} />
            </span>
          </Row>
        </li>
      ))}
    </ul>
  );
}

/** まとめて移すもの */
export interface Picked {
  readonly ids: ReadonlySet<string>;
  /** 移す先の保管庫の ID。まだ選んでいなければ空 */
  readonly to: string;
}

interface Picking {
  readonly picked: ReadonlySet<string>;
  readonly isMovable: (entry: ProductEntry) => boolean;
  readonly onPick: (id: string, isPicked: boolean) => void;
}

function Row({
  entry,
  picking,
  isSelected,
  Link,
  children,
}: {
  entry: ProductEntry;
  picking: Picking | null;
  isSelected: boolean;
  Link: Navigation['Link'];
  children: ReactNode;
}) {
  const { id } = entry;
  if (!picking) {
    return (
      <Link to={productPath(id)} aria-current={isSelected ? 'page' : undefined}>
        {children}
        <Icon name="forward" size={20} />
      </Link>
    );
  }
  const isMovable = picking.isMovable(entry);
  return (
    <label className="pick">
      {children}
      {/* 移せるのは、入れた人とオーナーだけ */}
      <input
        type="checkbox"
        disabled={!isMovable}
        checked={picking.picked.has(id)}
        onChange={({ target }) => {
          picking.onPick(id, target.checked);
        }}
      />
    </label>
  );
}

/** 「2026年11月3日に売った」 */
function disposedText(product: ProductEntry['product'], on: CalendarDate): string {
  const how = disposalOf(product)?.how;
  return how !== undefined && isKnownHow(how)
    ? `${dateText(on)}に${DISPOSAL_NAMES[how]}`
    : `${dateText(on)}${partingOf(product).short}`;
}
