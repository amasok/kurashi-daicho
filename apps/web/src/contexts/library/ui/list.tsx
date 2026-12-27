import {
  type CalendarDate,
  DISPOSAL_NAMES,
  disposalOf,
  isKnownHow,
  type Kind,
  kindOf,
  KINDS,
} from '@torisetsu/domain/library';
import { groupByPurchase, type ListItem, usedKinds } from '../application/lists.ts';
import type { ListOrder } from '../application/ports.ts';
import { isDisposed, isUnchecked, needsCheck, type ProductEntry } from '../application/state.ts';
import { Filter } from './filters.tsx';
import { ProductImage } from './jpeg.tsx';
import {
  agentDeed,
  dateText,
  type Delivery,
  modelTitle,
  ORDER_NAMES,
  productTitle,
} from './messages.ts';
import { type Navigation, productPath } from './navigation.ts';
import { Icon } from './pictures.tsx';
import { TopPane, type TopPaneProps } from './top-pane.tsx';
import { WaitingMark } from './waiting.tsx';

/** 一覧。種類と保管庫で絞れる。手放したものは、いちばん下にまとめる */
export function ListPane({
  shown,
  shownDisposed,
  kind,
  onKind,
  unchecked,
  onUnchecked,
  ...pane
}: TopPaneProps & {
  /** 選んだ保管庫の、使っているもの。期限が近い順 */
  shown: readonly ListItem[];
  /** 選んだ保管庫の、手放したもの */
  shownDisposed: readonly ListItem[];
  /** 絞っている種類。絞っていなければ null */
  kind: Kind | null;
  onKind: (kind: Kind | null) => void;
  /** 「確かめるもの」だけに絞っている */
  unchecked: boolean;
  onUnchecked: (unchecked: boolean) => void;
}) {
  const { library, state, selected, vaultNameOf, delivery, navigation } = pane;
  const kinds = usedKinds(pane.items);
  // 使っていない種類は出さない。1 種類だけなら、絞るものがない
  const chosen = kinds.length > 1 && kind !== null && kinds.includes(kind) ? kind : null;
  const ofKind = (items: readonly ListItem[]) =>
    chosen === null ? items : items.filter(({ entry }) => kindOf(entry.product) === chosen);
  const found = ofKind(shown);
  const waiting = found.filter(({ entry }) => needsCheck(state, entry));
  const items = unchecked ? waiting : found;
  const disposed = unchecked ? [] : ofKind(shownDisposed);
  const rows = { selected, vaultNameOf, delivery, Link: navigation.Link };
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
        {disposed.length > 0 && (
          <section aria-label="手放したもの">
            <h2>手放したもの</h2>
            <Items items={disposed} {...rows} />
          </section>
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
}: {
  items: readonly ListItem[];
  selected: string | null;
  vaultNameOf: TopPaneProps['vaultNameOf'];
  delivery: Delivery;
  Link: Navigation['Link'];
}) {
  return (
    <ul className="items">
      {items.map(({ entry, entry: { id, product, waiting } }) => (
        <li key={id}>
          <Link to={productPath(id)} aria-current={id === selected ? 'page' : undefined}>
            <ProductImage product={product} width={46} />
            <span className="item-text">
              <strong>{productTitle(product)}</strong>
              <span>
                {product.nickname !== undefined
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
            <Icon name="forward" size={20} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** 「2026年11月3日に売った」 */
function disposedText(product: ProductEntry['product'], on: CalendarDate): string {
  const how = disposalOf(product)?.how;
  return `${dateText(on)}に${how !== undefined && isKnownHow(how) ? DISPOSAL_NAMES[how] : '手放した'}`;
}
