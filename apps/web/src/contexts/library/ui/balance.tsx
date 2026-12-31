import { balanceChange, balanceKey, balancesOf, latestBalance } from '@torisetsu/domain/library';
import { isDisposed } from '../application/state.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { enteredBy } from './agent-note.tsx';
import { canChange } from './asset.tsx';
import { LineChart } from './car-chart.tsx';
import './car-log.css';
import { dateText, priceText } from './messages.ts';
import { balancePath } from './navigation.ts';
import { HistoryRow, SectionHead, type SectionProps } from './sections.tsx';

// 現金・預金の詳細 (docs/assets.md の「現金・預金」)。持ち分・値段・配当・会社のことは、どれもない

/** 題の下の帯。いまの残高と、1 つ前の残高との差 */
export function BalanceTotals({ entry, today }: Pick<SectionProps, 'entry' | 'today'>) {
  const { product } = entry;
  if (isDisposed(entry)) return null;
  const last = latestBalance(product, today);
  const change = balanceChange(product, today);
  return (
    <dl className="totals asset-totals">
      <div>
        <dt>いまの残高</dt>
        <dd>
          {last ? <Amount value={last.amount} /> : '残高がまだです'}
          {last && <span>{dateText(last.on)}</span>}
        </dd>
      </div>
      {change && (
        <div>
          <dt>前との差</dt>
          <dd>
            <Amount value={change.amount} isSigned />
            <span>前は {dateText(change.from.on)}</span>
          </dd>
        </div>
      )}
    </dl>
  );
}

/** 残高の移り変わりと記録 */
export function Balances(props: SectionProps) {
  const { entry, today, navigation } = props;
  const { product } = entry;
  const canEdit = canChange(props);
  const hidden = useAmountsHidden();
  const records = [...(product.balances ?? [])].sort((a, b) => b.on.localeCompare(a.on));
  const shown = balancesOf(product, today);
  if (records.length === 0 && !canEdit) return null;
  return (
    <section className="section" aria-label="残高">
      <SectionHead title="残高">
        {canEdit && (
          <navigation.Link to={balancePath(entry.id)} className="section-action">
            残高を入れる
          </navigation.Link>
        )}
      </SectionHead>
      {records.length === 0 && <p className="aside">残高は、まだありません。</p>}
      {/* 隠している間は、形からも額が分かるので出さない */}
      {shown.length > 1 && !hidden && (
        <LineChart
          title="残高の移り変わり（円）"
          points={shown.map(({ on, amount }) => ({ id: on, on, value: amount }))}
          textOf={priceText}
          head="残高"
          keepsAll
        />
      )}
      {records.length > 0 && (
        <details className="more-fields">
          <summary>残高の記録 {records.length} 件を見る</summary>
          <ul className="rows">
            {records.map(({ on, amount }) => (
              <HistoryRow
                key={on}
                to={canEdit ? balancePath(entry.id, on) : null}
                Link={navigation.Link}
                title={dateText(on)}
                details={enteredBy(product, balanceKey({ on }))}
                amount={<Amount value={amount} />}
              />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
