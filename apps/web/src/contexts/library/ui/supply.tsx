import {
  daysBetween,
  type Outlook,
  oneLine,
  type Purchase,
  purchasesOf,
  type Stock,
  type StockGap,
  stockGap,
  stocksOf,
  supplyOutlook,
} from '@torisetsu/domain/library';
import { type ReactNode, useState } from 'react';
import { isDisposed, type WriteProblem } from '../application/state.ts';
import { type ListedRise, listedRise, shownUnitPrice } from '../application/supply-input.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { Done, HistoryRow, SectionHead, type SectionProps, usePanel } from './entry-sections.tsx';
import {
  calledName,
  dateText,
  daysLeftText,
  problemTextFor,
  recountedText,
  perUnitText,
  quantityText,
  quantityWith,
  roundedUnitPrice,
} from './messages.ts';
import { purchasePath, stockPath } from './navigation.ts';
import { ProblemText, useAction } from './parts.tsx';
import { BoughtPanel } from './purchase-form.tsx';
import { StockPanel } from './stock-form.tsx';

/** はじめから見せる記録の数。残りは畳む */
const SHOWN_PURCHASES = 10;

/** 消耗品の、次に買う目安と、買った記録と、家にある量 */
export function Supply(props: SectionProps) {
  const { entry, today } = props;
  const [done, setDone] = useState<string | null>(null);
  const outlook = supplyOutlook(entry.product, today);
  return (
    <>
      {outlook && (
        <section className="section" aria-label="次に買う目安">
          <SectionHead title="次に買う目安" />
          <Done text={done} />
          <OutlookCard {...props} outlook={outlook} onDone={setDone} />
        </section>
      )}
      <Purchases {...props} />
      <Stocks {...props} />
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
  onDone,
}: SectionProps & { outlook: Outlook; onDone: (text: string) => void }) {
  const [card, panel, setPanel] = usePanel<'bought' | 'stock' | 'gap'>();
  const { id, product } = entry;
  const name = calledName(product);
  const rise = listedRise(product, today);
  const gap = stockGap(product, today);
  const panelProps = {
    ...{ library, entry, today, disabled },
    onClose: () => {
      setPanel(null);
    },
  };
  const finish = (text: string) => {
    setPanel(null, { returns: false });
    onDone(text);
  };
  return (
    <div ref={card} className="deadline">
      <OutlookText outlook={outlook} viewOnly={viewOnly} />
      {rise && <Rise rise={rise} />}
      {!viewOnly && panel === null && (
        <div className="deadline-actions">
          <BoughtButton
            name={name}
            disabled={disabled}
            onOpen={() => {
              setPanel('bought');
            }}
          />
          <button
            type="button"
            data-panel="stock"
            className="button button-small"
            aria-label={`${oneLine(name)}の家にある量を入れる`}
            aria-disabled={disabled}
            onClick={() => {
              if (!disabled) setPanel('stock');
            }}
          >
            家にある量
          </button>
        </div>
      )}
      {gap && panel === null && (
        <Gap
          gap={gap}
          viewOnly={viewOnly}
          disabled={disabled}
          problemText={problemTextFor(product)}
          onAdd={() => {
            setPanel('gap');
          }}
          onKeep={async () => {
            const problem = await library.entries.keepStockGap(id, gap, today);
            if (!problem) onDone('買った記録は足さずに、このままにしました。');
            return problem;
          }}
        />
      )}
      {(panel === 'bought' || panel === 'gap') && (
        <BoughtPanel
          {...panelProps}
          gap={panel === 'gap' ? gap : undefined}
          onDone={(on, after) => {
            finish(
              `${dateText(on)}に買ったことを記録しました。${after ? recountedText(after) : ''}`,
            );
          }}
        />
      )}
      {panel === 'stock' && (
        <StockPanel
          {...panelProps}
          onDone={(on) => {
            finish(`${dateText(on)}の、家にある量を記録しました。`);
          }}
        />
      )}
    </div>
  );
}

/** 買った記録が抜けているかもしれない。前に数えた量と、その後に買った量より、多く残っている */
function Gap({
  gap: { after, until, quantity, unit },
  viewOnly,
  disabled,
  problemText,
  onAdd,
  onKeep,
}: {
  gap: StockGap;
  viewOnly: boolean;
  disabled: boolean;
  problemText: (problem: WriteProblem) => string;
  onAdd: () => void;
  onKeep: () => Promise<WriteProblem | null>;
}) {
  const [busy, problem, run] = useAction();
  return (
    <div className="stock-gap">
      <p>
        <strong>買った記録が抜けているかもしれません</strong>
        <br />
        {dateText(after)}の後から {dateText(until)}までに、あと{' '}
        {quantityWith({ quantity, unit }, '買っていませんか。')}
      </p>
      {!viewOnly && (
        <div className="deadline-actions">
          <button
            type="button"
            data-panel="gap"
            className="button button-small"
            aria-disabled={disabled || busy}
            onClick={() => {
              if (!disabled && !busy) onAdd();
            }}
          >
            買った記録を足す
          </button>
          <button
            type="button"
            className="button button-small"
            aria-disabled={disabled || busy}
            onClick={() => {
              if (!disabled) run(onKeep);
            }}
          >
            このままにする
          </button>
        </div>
      )}
      <ProblemText problem={problem} text={problemText} />
    </div>
  );
}

export function BoughtButton({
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
    return <p>あと {outlook.needed} 回、買った日か家にある量を記録すると、目安が出ます。</p>;
  }
  const { status, dueOn, daysLeft } = outlook;
  const isLapsed = status === 'lapsed';
  return (
    <>
      <div className="deadline-head">
        <h3>{isLapsed ? '買わなくなった？' : '次の目安日'}</h3>
        {!isLapsed && <strong>{daysLeftText(daysLeft)}</strong>}
      </div>
      {!isLapsed && <p className="deadline-date">{dateText(dueOn)}</p>}
      <p className="aside">
        {lastingText(outlook, isLapsed ? 'でした。' : 'です。')}
        {isLapsed && !viewOnly && '使わなくなったなら、下の「もう買わない」で一覧から外せます。'}
      </p>
    </>
  );
}

/** いつの、どれだけの量が、何日もつか */
function lastingText(
  { stock, lastOn, expectedDays, dueOn }: Exclude<Outlook, { status: 'too-few' }>,
  end: string,
): string {
  const isAfter = stock !== undefined && lastOn > stock.on;
  if (stock?.quantity === 0 && !isAfter) {
    return `${dateText(stock.on)}に数えたときに、なくなっていました。`;
  }
  // 数えたときになければ、もつのは、その後に買った分だけ
  if (!stock || stock.quantity === 0) {
    return `前に買ったのは ${dateText(lastOn)} で、${String(expectedDays)} 日ほどもつ見込み${end}`;
  }
  // 数えた日からの日数。`expectedDays` は、最後に買った日から数えている
  const days = daysBetween(stock.on, dueOn);
  const counted = `${dateText(stock.on)}に数えた `;
  const rest = `${isAfter ? 'と、その後に買った分' : ''}で、${String(days)} 日ほどもつ見込み${end}`;
  return `${counted}${quantityWith(stock, rest)}`;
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

/** 家にある量を数えた記録。新しいものから。1 つもなければ、枠ごと出さない */
function Stocks({ entry, navigation, disabled }: SectionProps) {
  const stocks = stocksOf(entry.product).reverse();
  if (stocks.length === 0) return null;
  const canEdit = !disabled && !isDisposed(entry);
  return (
    <section className="section" aria-label="家にある量">
      <SectionHead title="家にある量" />
      <ul className="rows">
        {stocks.map((stock) => (
          <HistoryRow
            key={stock.id}
            to={canEdit ? stockPath(entry.id, stock.id) : null}
            Link={navigation.Link}
            title={dateText(stock.on)}
            details={keptText(stock)}
            amount={quantityText(stock)}
          />
        ))}
      </ul>
    </section>
  );
}

const keptText = ({ extra, unit }: Stock): string[] =>
  extra === undefined
    ? []
    : [`買った記録より ${quantityWith({ quantity: extra, unit }, '多いまま')}`];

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
