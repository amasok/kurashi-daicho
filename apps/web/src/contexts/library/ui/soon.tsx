import { type CalendarDate, oneLine, type StockInput } from '@torisetsu/domain/library';
import { useState } from 'react';
import { seenCare } from '../application/care-input.ts';
import type { SoonRow } from '../application/lists.ts';
import { vaultOf } from '../application/state.ts';
import { namedWithTarget } from '../application/target-names.ts';
import { DonePanel } from './care-form.tsx';
import { BoughtButton, DoneButton } from './quick-buttons.tsx';
import { Done, usePanel } from './sections.tsx';
import { ProductImage } from './jpeg.tsx';
import { LateScreen } from './late-screen.tsx';
import { LATE_SHARE } from './late-screens.ts';
import { calledName, dateText, daysLeftText, recountedText } from './messages.ts';
import { productPath } from './navigation.ts';
import { BoughtPanel } from './purchase-form.tsx';
import type { TopPaneProps } from './top-pane.tsx';
import { WaitingMark } from './waiting-mark.tsx';

/** はじめから見せる数。目安のものが、まだ先の期限を押し下げすぎないように、残りは畳む */
const SHOWN_ROWS = 3;

/** 期限の画面の、期限とは別の枠。買うものとメンテ。目安が近いものがなければ、枠ごと出さない */
export function SoonFrame({
  rows,
  today,
  pane,
}: {
  rows: readonly SoonRow[];
  today: CalendarDate;
  pane: TopPaneProps;
}) {
  const [done, setDone] = useState<string | null>(null);
  /** 伝えているのは、買ったことではなく、やったこと */
  const [isTask, setTask] = useState(false);
  const [isWhole, setWhole] = useState(false);
  /** 枠を開いている行。順番が後ろにずれても、入力を消さないように畳まない */
  const [open, setOpen] = useState<readonly string[]>([]);
  const shown = rows.filter(
    (row, index) => isWhole || index < SHOWN_ROWS || open.includes(keyOf(row)),
  );
  const [sharing, panel, setPanel] = usePanel<'share'>();
  const more = rows.length - shown.length;
  return (
    <>
      <Done text={done} Tick={isTask ? pane.navigation.Tick : undefined} />
      {rows.length > 0 && (
        <section className="soon-frame" aria-label="そろそろやること">
          <h2>そろそろやること</h2>
          <ul className="items">
            {shown.map((row) => (
              <Row
                key={keyOf(row)}
                {...{ row, today, pane }}
                onPanel={(isOpen) => {
                  // 同じものをもう 1 回記録しても、結果を伝え直せるようにする
                  if (isOpen) setDone(null);
                  const key = keyOf(row);
                  setOpen((keys) => [
                    ...keys.filter((each) => each !== key),
                    ...(isOpen ? [key] : []),
                  ]);
                }}
                onDone={(after) => {
                  const name = calledName(row.entry.product);
                  setTask(row.task !== undefined);
                  setDone(
                    row.task
                      ? `「${name}」の「${oneLine(row.task.name)}」をやったことを記録しました。まちがえたときは、開いて記録を消してください。`
                      : `「${name}」を買ったことを記録しました。${
                          after
                            ? `${recountedText(after)}まちがえたときは、開いて記録を消し、家にある量も直してください。`
                            : 'まちがえたときは、開いて記録を消してください。'
                        }`,
                  );
                }}
              />
            ))}
          </ul>
          {(more > 0 || isWhole) && rows.length > SHOWN_ROWS && (
            <button
              type="button"
              className="button button-small soon-more"
              aria-expanded={isWhole}
              onClick={() => {
                setWhole(!isWhole);
              }}
            >
              {isWhole ? '近いものだけにする' : `ほかの ${String(more)} 件も見る`}
            </button>
          )}
          <p className="aside">買った間隔や家にある量と、メンテの間隔からの目安です。</p>
          {/* 読むだけなので、見るだけの人も、つながっていないときも使える */}
          {rows.some(({ task }) => !task) && (
            <div ref={sharing}>
              <button
                type="button"
                data-panel="share"
                className="button button-small soon-more"
                aria-expanded={panel !== null}
                onClick={() => {
                  setPanel(panel ? null : 'share');
                }}
              >
                買うものを送る
              </button>
              {panel && (
                <LateScreen
                  late={LATE_SHARE}
                  props={{
                    rows,
                    onShared: () => {
                      setPanel(null);
                    },
                  }}
                  head={null}
                  isPane
                />
              )}
            </div>
          )}
        </section>
      )}
    </>
  );
}

const keyOf = ({ entry, task }: SoonRow): string => `${entry.id} ${task?.id ?? ''}`;

function Row({
  row: { entry, task, dueOn, daysLeft },
  today,
  pane: { library, state, navigation, writable, vaultNameOf, selected, delivery },
  onPanel,
  onDone,
}: {
  row: SoonRow;
  today: CalendarDate;
  pane: TopPaneProps;
  onPanel: (isOpen: boolean) => void;
  /** @param after 数えた量にも足したなら、足した後の量 */
  onDone: (after?: StockInput) => void;
}) {
  const [card, panel, change] = usePanel<'bought' | 'done'>();
  const setPanel = (...next: Parameters<typeof change>) => {
    change(...next);
    onPanel(next[0] !== null);
  };
  const { id, product, waiting, locked } = entry;
  const vault = vaultNameOf(entry);
  const canChange = locked === null && vaultOf(state, entry)?.canChange !== false;
  const seen = task && seenCare(product, task.id);
  const panelProps = {
    ...{ library, entry, today, disabled: !writable },
    onClose: () => {
      setPanel(null);
    },
  };
  const close = () => {
    setPanel(null, { returns: false });
  };
  return (
    <li>
      <div ref={card}>
        <navigation.SwipeDone
          disabled={!task || !canChange || !writable || panel !== null}
          onDone={() => {
            setPanel('done');
          }}
        >
          <div className="soon-row">
            <navigation.Link
              to={productPath(id)}
              aria-current={id === selected ? 'page' : undefined}
            >
              <ProductImage product={product} width={46} />
              <span className="item-text">
                <strong>{namedWithTarget(entry, state.entries)}</strong>
                <span>
                  {task && `${oneLine(task.name)}\u3000`}
                  <span className="whole">{daysLeftText(daysLeft)}</span>
                  {'\u3000'}
                  <span className="whole">{dateText(dueOn)}</span>
                </span>
                {vault !== undefined && <span>{vault}</span>}
                <WaitingMark waiting={waiting} delivery={delivery} />
              </span>
            </navigation.Link>
            {canChange &&
              panel === null &&
              (task ? (
                <DoneButton
                  name={`${calledName(product)}の${oneLine(task.name)}`}
                  disabled={!writable}
                  isMain
                  onOpen={() => {
                    setPanel('done');
                  }}
                />
              ) : (
                <BoughtButton
                  name={calledName(product)}
                  disabled={!writable}
                  onOpen={() => {
                    setPanel('bought');
                  }}
                />
              ))}
          </div>
        </navigation.SwipeDone>
        {panel === 'bought' && (
          <BoughtPanel
            {...panelProps}
            onDone={(_on, after) => {
              close();
              onDone(after);
            }}
          />
        )}
        {panel === 'done' && seen && (
          <DonePanel
            {...panelProps}
            found={seen}
            onDone={() => {
              close();
              onDone();
            }}
          />
        )}
      </div>
    </li>
  );
}
