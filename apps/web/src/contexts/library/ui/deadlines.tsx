import { type CalendarDate, oneLine } from '@torisetsu/domain/library';
import { Fragment, useMemo } from 'react';
import {
  type DeadlineList,
  type DeadlineRow,
  listDeadlines,
  listSoon,
} from '../application/lists.ts';
import { shownVaultOf } from '../application/state.ts';
import { namedWithTarget } from '../application/target-names.ts';
import { ProductImage } from './jpeg.tsx';
import { dateText, daysLeftText } from './messages.ts';
import { productPath } from './navigation.ts';
import { TodayReminders } from './reminders.tsx';
import { SoonFrame } from './soon.tsx';
import { TopPane, type TopPaneProps } from './top-pane.tsx';
import { WaitingMark } from './waiting-mark.tsx';

const SECTIONS = [
  ['過ぎたもの', 'overdue'],
  ['30 日以内', 'within30Days'],
  ['半年以内', 'withinHalfYear'],
  ['その先', 'later'],
] as const satisfies readonly (readonly [string, keyof DeadlineList])[];

/** 残りがこの日数以内なら、赤で出す */
const SOON_WITHIN_DAYS = 30;

/** 期限。すべての種類を混ぜて、近い順に出す。はじめに開く画面 */
export function DeadlinesPane({
  today,
  onReminders,
  ...pane
}: TopPaneProps & {
  today: CalendarDate;
  /** 一覧で、リマインダーをすべて見る */
  onReminders: () => void;
}) {
  const { state } = pane;
  const vaultId = shownVaultOf(state)?.id;
  const { list, soon } = useMemo(() => {
    const entries =
      vaultId === undefined
        ? state.entries
        : state.entries.filter((entry) => entry.vaultId === vaultId);
    return { list: listDeadlines(entries, today), soon: listSoon(entries, today) };
  }, [state.entries, today, vaultId]);
  const { urgent } = list;
  return (
    <TopPane
      title={
        // 広い画面では、アプリの名前を左に出している
        <>
          <span className="only-narrow">{import.meta.env.APP_NAME}</span>
          <span className="only-wide">期限</span>
        </>
      }
      pane={pane}
    >
      {urgent && <Urgent row={urgent} more={list.moreUrgent} pane={pane} />}
      <div className="list">
        <TodayReminders pane={pane} onAll={onReminders} />
        {SECTIONS.map(([title, name]) => (
          <Fragment key={name}>
            {/* 目安なので、過ぎた期限と 30 日以内の期限より下、まだ先の期限より上に置く */}
            {name === 'withinHalfYear' && <SoonFrame rows={soon} today={today} pane={pane} />}
            {list[name].length > 0 && (
              <section aria-label={title}>
                <h2>{title}</h2>
                <ul className="items">
                  {list[name].map((row) => (
                    <Row key={`${row.entry.id} ${row.deadline.id}`} row={row} pane={pane} />
                  ))}
                </ul>
              </section>
            )}
          </Fragment>
        ))}
        {!urgent &&
          soon.length === 0 &&
          SECTIONS.every(([, name]) => list[name].length === 0) &&
          state.complete &&
          pane.items.length > 0 && (
            <p className="note">
              {vaultId !== undefined && 'この保管庫には、'}
              まだ期限がありません。「登録」から足せます。
            </p>
          )}
      </div>
    </TopPane>
  );
}

/** 目立たせる帯。いちばん先の 1 件だけ */
function Urgent({
  row: { entry, deadline },
  more,
  pane: { state, navigation, vaultNameOf, selected, delivery },
}: {
  row: DeadlineRow;
  more: number;
  pane: TopPaneProps;
}) {
  const { product } = entry;
  const isMaturity = deadline.item === 'maturity';
  return (
    <navigation.Link
      to={productPath(entry.id)}
      className="next"
      aria-current={entry.id === selected ? 'page' : undefined}
    >
      <span className="next-text">
        <span>
          {isMaturity
            ? deadline.daysLeft > 0
              ? 'もうすぐ満期です'
              : '満期が来ました。お金が返ってきたら、開いて「返ってきた」を押してください'
            : deadline.daysLeft < 0
              ? '過ぎています。もう済んでいれば、開いて「更新した」を押してください'
              : 'そろそろ手続きが要ります'}
        </span>
        <strong>
          {`${namedWithTarget(entry, state.entries)}の${oneLine(deadline.name)}\u3000`}
          <span className="whole">{daysLeftText(deadline.daysLeft)}</span>
        </strong>
        <span>{[dateText(deadline.dueOn), vaultNameOf(entry)].filter(Boolean).join('\u3000')}</span>
        <WaitingMark waiting={entry.waiting} delivery={delivery} />
        {more > 0 && <span>手続きが要るものは、ほかに {more} 件あります</span>}
      </span>
      <ProductImage product={product} width={64} />
    </navigation.Link>
  );
}

function Row({
  row: { entry, deadline },
  pane: { state, navigation, vaultNameOf, selected, delivery },
}: {
  row: DeadlineRow;
  pane: TopPaneProps;
}) {
  const { id, product, waiting } = entry;
  const vault = vaultNameOf(entry);
  return (
    <li>
      <navigation.Link to={productPath(id)} aria-current={id === selected ? 'page' : undefined}>
        <ProductImage product={product} width={46} />
        <span className="item-text">
          <strong>{namedWithTarget(entry, state.entries)}</strong>
          <span>
            {`${oneLine(deadline.name)}\u3000`}
            <span className="whole">{dateText(deadline.dueOn)}</span>
          </span>
          {vault !== undefined && <span>{vault}</span>}
          <WaitingMark waiting={waiting} delivery={delivery} />
        </span>
        <strong className="days-left" data-soon={deadline.daysLeft <= SOON_WITHIN_DAYS}>
          {daysLeftText(deadline.daysLeft)}
        </strong>
      </navigation.Link>
    </li>
  );
}
