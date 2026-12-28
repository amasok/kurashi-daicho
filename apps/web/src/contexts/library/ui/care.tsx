import {
  careLogOf,
  type CareOutlook,
  type CareRecord,
  oneLine,
  shownCare,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import {
  careNameOf,
  distanceText,
  hasOdometer,
  NO_OUTLOOK,
  type SeenCare,
  seenCare,
} from '../application/care-input.ts';
import { isDisposed } from '../application/state.ts';
import { Amount } from './amount.tsx';
import { DonePanel } from './care-form.tsx';
import { Done, HistoryRow, SectionHead, type SectionProps, usePanel } from './entry-sections.tsx';
import { dateText, daysLeftText } from './messages.ts';
import { carePath, careRecordPath } from './navigation.ts';
import { Icon } from './pictures.tsx';

/** 車と家のメンテ。やることと目安と、やった記録。1 つもなければ、足す道だけを小さく出す */
export function Care(props: SectionProps) {
  const { entry, today, disabled, viewOnly, navigation } = props;
  const [done, setDone] = useState<string | null>(null);
  const { product } = entry;
  // 手放したものには、目安を出さない
  const tasks = shownCare(product, today);
  const records = careLogOf(product).reverse();
  const canAdd = !viewOnly && !isDisposed(entry);
  if (tasks.length === 0 && records.length === 0 && !canAdd) return null;
  return (
    <section className="section" aria-label="メンテ">
      <SectionHead title="メンテ">
        {!disabled && canAdd && (
          <navigation.Link to={carePath(entry.id)} className="section-action">
            やることを足す
          </navigation.Link>
        )}
      </SectionHead>
      <Done text={done} Tick={navigation.Tick} />
      {tasks.length > 0 ? (
        <ul className="items care-tasks">
          {tasks.map(({ task, outlook }) => {
            const seen = seenCare(product, task.id);
            return (
              seen && (
                <TaskRow
                  key={task.id}
                  {...props}
                  seen={seen}
                  outlook={outlook}
                  onOpen={() => {
                    // 同じ日にもう 1 回記録しても、結果を伝え直せるようにする
                    setDone(null);
                  }}
                  onDone={(text) => {
                    setDone(text);
                  }}
                />
              )
            );
          })}
        </ul>
      ) : (
        canAdd && (
          <p className="aside">
            {hasOdometer(product) ? '洗車やオイル交換' : '換気扇やフィルターの掃除'}
            などの、次の目安を出せます。
          </p>
        )
      )}
      {records.length > 0 && <Records {...props} records={records} />}
    </section>
  );
}

function TaskRow({
  library,
  navigation,
  entry,
  today,
  disabled,
  viewOnly,
  seen,
  outlook,
  onOpen,
  onDone,
}: SectionProps & {
  seen: SeenCare;
  outlook: CareOutlook;
  onOpen: () => void;
  onDone: (text: string) => void;
}) {
  const [card, panel, setPanel] = usePanel<'done'>();
  const { task } = seen;
  const name = oneLine(task.name);
  const text = (
    <span className="item-text">
      <strong>
        {name}
        {!disabled && <span className="visually-hidden">を直す</span>}
      </strong>
      <OutlookText outlook={outlook} />
    </span>
  );
  const open = () => {
    onOpen();
    setPanel('done');
  };
  return (
    <li>
      <div ref={card}>
        <navigation.SwipeDone disabled={disabled || viewOnly || panel !== null} onDone={open}>
          <div className="soon-row">
            {disabled ? (
              text
            ) : (
              <navigation.Link to={carePath(entry.id, task.id)}>
                {text}
                <Icon name="forward" size={20} />
              </navigation.Link>
            )}
            {!viewOnly && panel === null && (
              <DoneButton
                name={name}
                disabled={disabled}
                isMain={outlook.status === 'soon'}
                onOpen={open}
              />
            )}
          </div>
        </navigation.SwipeDone>
        {panel === 'done' && (
          <DonePanel
            {...{ library, entry, today, disabled }}
            found={seen}
            onClose={() => {
              setPanel(null);
            }}
            onDone={(on) => {
              setPanel(null, { returns: false });
              onDone(`${dateText(on)}に「${name}」をやったことを記録しました。`);
            }}
          />
        )}
      </div>
    </li>
  );
}

function OutlookText({ outlook }: { outlook: CareOutlook }) {
  const lastOn = 'lastOn' in outlook ? outlook.lastOn : undefined;
  return (
    <>
      {'dueOn' in outlook ? (
        <span>
          <span className="whole">{daysLeftText(outlook.daysLeft)}</span>
          {'\u3000'}
          <span className="whole">
            {dateText(outlook.dueOn)}
            {outlook.by === 'distance' && '（走行距離から）'}
          </span>
        </span>
      ) : (
        <span>{NO_OUTLOOK[outlook.status]}</span>
      )}
      {lastOn !== undefined && <span>最後にやった日 {dateText(lastOn)}</span>}
    </>
  );
}

export function DoneButton({
  name,
  disabled,
  isMain,
  onOpen,
}: {
  /** 「うちの車のオイル交換」 */
  name: string;
  disabled: boolean;
  /** 目安の近いものだけを、目立たせる */
  isMain: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      data-panel="done"
      className={`button button-small${isMain ? ' button-main' : ''}`}
      aria-label={`${name}をやった`}
      aria-disabled={disabled}
      onClick={() => {
        if (!disabled) onOpen();
      }}
    >
      やった
    </button>
  );
}

/** やった記録。新しいものから。最後の日は上に出ているので、畳んでおく */
function Records({
  entry,
  navigation,
  disabled,
  records,
}: SectionProps & { records: readonly CareRecord[] }) {
  const canEdit = !disabled && !isDisposed(entry);
  return (
    <details className="more-fields">
      <summary>やった記録 {records.length} 件を見る</summary>
      <ul className="rows">
        {records.map((record) => (
          <HistoryRow
            key={record.id}
            to={canEdit ? careRecordPath(entry.id, record.id) : null}
            Link={navigation.Link}
            title={careNameOf(entry.product, record.taskId)}
            details={detailsOf(record)}
            amount={record.price !== undefined && <Amount value={record.price} />}
          />
        ))}
      </ul>
    </details>
  );
}

const detailsOf = ({ on, odometer, shop, note }: CareRecord): string[] =>
  [
    [dateText(on), odometer !== undefined && distanceText(odometer)].filter(Boolean).join('\u3000'),
    shop !== undefined && oneLine(shop),
    note,
  ].filter((detail) => detail !== false && detail !== undefined);
