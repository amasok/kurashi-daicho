import {
  type CalendarDate,
  type Outlook,
  oneLine,
  type Purchase,
  purchasesOf,
  supplyOutlook,
} from '@torisetsu/domain/library';
import { type ReactNode, useState } from 'react';
import type { SoonRow } from '../application/lists.ts';
import { isDisposed, vaultOf } from '../application/state.ts';
import { type ListedRise, listedRise, shownUnitPrice } from '../application/supply-input.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { Done, HistoryRow, SectionHead, type SectionProps, usePanel } from './entry-sections.tsx';
import { ProductImage } from './jpeg.tsx';
import {
  calledName,
  dateText,
  daysLeftText,
  perUnitText,
  quantityText,
  roundedUnitPrice,
} from './messages.ts';
import { productPath, purchasePath } from './navigation.ts';
import { BoughtPanel } from './purchase-form.tsx';
import type { TopPaneProps } from './top-pane.tsx';
import { WaitingMark } from './waiting.tsx';

/** はじめから見せる記録の数。残りは畳む */
const SHOWN_PURCHASES = 10;

/** 消耗品の、次に買う目安と、買った記録 */
export function Supply(props: SectionProps) {
  const { entry, today } = props;
  const [bought, setBought] = useState<string | null>(null);
  const outlook = supplyOutlook(entry.product, today);
  return (
    <>
      {outlook && (
        <section className="section" aria-label="次に買う目安">
          <SectionHead title="次に買う目安" />
          <Done text={bought} />
          <OutlookCard
            {...props}
            outlook={outlook}
            onBought={(on) => {
              setBought(`${dateText(on)}に買ったことを記録しました。`);
            }}
          />
        </section>
      )}
      <Purchases {...props} />
    </>
  );
}

function OutlookCard({
  library,
  entry,
  today,
  disabled,
  viewOnly,
  outlook,
  onBought,
}: SectionProps & { outlook: Outlook; onBought: (on: CalendarDate) => void }) {
  const [card, panel, setPanel] = usePanel<'bought'>();
  const rise = listedRise(entry.product, today);
  return (
    <div ref={card} className="deadline">
      <OutlookText outlook={outlook} viewOnly={viewOnly} />
      {rise && <Rise rise={rise} />}
      {!viewOnly && panel === null && (
        <div className="deadline-actions">
          <BoughtButton
            name={calledName(entry.product)}
            disabled={disabled}
            onOpen={() => {
              setPanel('bought');
            }}
          />
        </div>
      )}
      {panel === 'bought' && (
        <BoughtPanel
          {...{ library, entry, today, disabled }}
          onClose={() => {
            setPanel(null);
          }}
          onDone={(on) => {
            setPanel(null, { returns: false });
            onBought(on);
          }}
        />
      )}
    </div>
  );
}

function BoughtButton({
  name,
  disabled,
  onOpen,
}: {
  name: string;
  disabled: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      data-panel="bought"
      className="button button-main button-small"
      aria-label={`${oneLine(name)}を買った`}
      aria-disabled={disabled}
      onClick={() => {
        if (!disabled) onOpen();
      }}
    >
      買った
    </button>
  );
}

function OutlookText({ outlook, viewOnly }: { outlook: Outlook; viewOnly: boolean }) {
  if (outlook.status === 'too-few') {
    return <p>あと {outlook.needed} 回記録すると、目安が出ます。</p>;
  }
  const { status, dueOn, daysLeft, expectedDays, lastOn } = outlook;
  const isLapsed = status === 'lapsed';
  return (
    <>
      <div className="deadline-head">
        <h3>{isLapsed ? '買わなくなった？' : '次の目安日'}</h3>
        {!isLapsed && <strong>{daysLeftText(daysLeft)}</strong>}
      </div>
      {!isLapsed && <p className="deadline-date">{dateText(dueOn)}</p>}
      <p className="aside">
        前に買ったのは {dateText(lastOn)} で、{expectedDays} 日ほどもつ見込み
        {isLapsed ? 'でした。' : 'です。'}
        {isLapsed && !viewOnly && '使わなくなったなら、下の「もう買わない」で一覧から外せます。'}
      </p>
    </>
  );
}

/** 上がった割合からも金額の見当がつくので、隠している間は、上がったことだけを出す */
function Rise({ rise: { latest, usual, rate, purchase } }: { rise: ListedRise }) {
  const hidden = useAmountsHidden();
  return (
    <p>
      <strong>値上がりしています</strong>
      <br />
      {perUnitText(purchase)} <Amount value={roundedUnitPrice(usual)} /> →{' '}
      <Amount value={roundedUnitPrice(latest)} />
      {!hidden && (
        <span className="whole">（{Math.round(rate * 100).toLocaleString('ja-JP')}% 高い）</span>
      )}
    </p>
  );
}

/** これまでの記録。新しいものから */
function Purchases({ entry, navigation, disabled }: SectionProps) {
  const purchases = purchasesOf(entry.product).reverse();
  const canEdit = !disabled && !isDisposed(entry);
  const rows = (shown: readonly Purchase[]) => (
    <ul className="rows">
      {shown.map((purchase) => (
        <HistoryRow
          key={purchase.id}
          to={canEdit ? purchasePath(entry.id, purchase.id) : null}
          Link={navigation.Link}
          title={dateText(purchase.on)}
          details={detailsOf(purchase)}
          amount={purchase.price !== undefined && <Amount value={purchase.price} />}
        />
      ))}
    </ul>
  );
  const older = purchases.slice(SHOWN_PURCHASES);
  return (
    <section className="section" aria-label="買った記録">
      <SectionHead title="買った記録" />
      {purchases.length === 0 ? (
        <p className="aside">まだありません。</p>
      ) : (
        rows(purchases.slice(0, SHOWN_PURCHASES))
      )}
      {older.length > 0 && (
        <details className="more-fields">
          <summary>これより前の {older.length} 件を見る</summary>
          {rows(older)}
        </details>
      )}
    </section>
  );
}

function detailsOf(purchase: Purchase): ReactNode[] {
  const { quantity, unit, shop, note } = purchase;
  const unitPrice = shownUnitPrice(purchase);
  return [
    quantity !== undefined && (
      <>
        {quantityText({ quantity, unit })}
        {unitPrice && (
          <>
            （{perUnitText(purchase)} <Amount value={roundedUnitPrice(unitPrice.amount)} />）
          </>
        )}
      </>
    ),
    shop !== undefined && oneLine(shop),
    note,
  ].filter((detail) => detail !== false && detail !== undefined);
}

/** 期限の画面の、期限とは別の枠。目安が近いものがなければ、枠ごと出さない */
export function SoonFrame({
  rows,
  today,
  pane,
}: {
  rows: readonly SoonRow[];
  today: CalendarDate;
  pane: TopPaneProps;
}) {
  const [bought, setBought] = useState<string | null>(null);
  return (
    <>
      <Done text={bought} />
      {rows.length > 0 && (
        <section className="soon-frame" aria-label="そろそろ買うもの">
          <h2>そろそろ買うもの</h2>
          <ul className="items">
            {rows.map((row) => (
              <SupplyRow
                key={row.entry.id}
                {...{ row, today, pane }}
                onBought={() => {
                  setBought(
                    `「${calledName(row.entry.product)}」を買ったことを記録しました。まちがえたときは、開いて記録を消してください。`,
                  );
                }}
              />
            ))}
          </ul>
          <p className="aside">買った間隔からの目安です。</p>
        </section>
      )}
    </>
  );
}

function SupplyRow({
  row: { entry, dueOn, daysLeft },
  today,
  pane: { library, state, navigation, writable, vaultNameOf, selected, delivery },
  onBought,
}: {
  row: SoonRow;
  today: CalendarDate;
  pane: TopPaneProps;
  onBought: () => void;
}) {
  const [card, panel, setPanel] = usePanel<'bought'>();
  const { id, product, waiting, locked } = entry;
  const vault = vaultNameOf(entry);
  const canChange = locked === null && vaultOf(state, entry)?.canChange !== false;
  return (
    <li>
      <div ref={card}>
        <div className="soon-row">
          <navigation.Link to={productPath(id)} aria-current={id === selected ? 'page' : undefined}>
            <ProductImage product={product} width={46} />
            <span className="item-text">
              <strong>{calledName(product)}</strong>
              <span>
                <span className="whole">{daysLeftText(daysLeft)}</span>
                {'\u3000'}
                <span className="whole">{dateText(dueOn)}</span>
              </span>
              {vault !== undefined && <span>{vault}</span>}
              <WaitingMark waiting={waiting} delivery={delivery} />
            </span>
          </navigation.Link>
          {canChange && panel === null && (
            <BoughtButton
              name={calledName(product)}
              disabled={!writable}
              onOpen={() => {
                setPanel('bought');
              }}
            />
          )}
        </div>
        {panel === 'bought' && (
          <BoughtPanel
            {...{ library, entry, today }}
            disabled={!writable}
            onClose={() => {
              setPanel(null);
            }}
            onDone={() => {
              setPanel(null, { returns: false });
              onBought();
            }}
          />
        )}
      </div>
    </li>
  );
}
