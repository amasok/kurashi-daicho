import {
  keysOfGroups,
  undoGroups,
  type UndoGroup,
  undone,
  undoPlan,
  type UndoPlan,
} from '@torisetsu/domain/library';
import { restoredSchedule } from '@torisetsu/domain/reminder';
import { useEffect, useRef, useState } from 'react';
import type { Library } from '../application/library.ts';
import type { ProductEntry } from '../application/state.ts';
import { useAmountsHidden } from './amount.tsx';
import { type ChangedRow, changedRows } from './changed-text.ts';
import { Question } from './confirm.tsx';
import { problemTextFor, uncheckedText, UNDO_PROBLEMS } from './messages.ts';
import { useTargetName } from './target-name.ts';

// エージェントが変えた項目を、前の内容に戻す (docs/assets.md の「前の内容に戻す」)

export interface UndoProps {
  readonly library: Library;
  readonly entry: ProductEntry;
  readonly disabled: boolean;
  /** 戻した */
  readonly onUndone: () => void;
}

/** 確かめを開いたときの内容。保存するときに、これから変わっていないかを見る */
interface Asked {
  readonly product: ProductEntry['product'];
  readonly plan: UndoPlan;
}

/**
 * 押すと、戻る項目と戻した後の値を並べて確かめる
 * @param only 1 つの組だけを戻すときの、その項目
 */
export function UndoButton({
  library,
  entry,
  disabled,
  onUndone,
  only,
  label,
  name,
}: UndoProps & { only?: readonly string[]; label: string; name?: string }) {
  const [asked, setAsked] = useState<Asked | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (!asked && opened.current) trigger.current?.focus();
    opened.current = asked !== null;
  }, [asked]);
  const current = useRef(entry.product);
  useEffect(() => {
    current.current = entry.product;
  }, [entry.product]);
  const ask = () => {
    const product = current.current;
    const groups = undoGroups(product).filter(
      ({ changes }) => !only || changes.some(({ key }) => only.includes(key)),
    );
    // 前の版が読める形なら、`undoGroups` は空でない
    setAsked({
      product,
      plan: undoPlan(product as Editable, groups, Date.now(), restoredSchedule),
    });
  };
  if (!asked) {
    return (
      <button
        ref={trigger}
        type="button"
        className={only ? 'button button-text' : 'button'}
        aria-label={name}
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) ask();
        }}
      >
        {label}
      </button>
    );
  }
  const { product, plan } = asked;
  const close = () => {
    setAsked(null);
  };
  return (
    <UndoQuestion
      {...{ product, plan, disabled }}
      onClose={close}
      action={async () => {
        const keys = keysOfGroups(plan.groups);
        const found = await library.entries.undo(entry.id, product, (latest, shown, now) =>
          undone(latest, shown, keys, now, restoredSchedule),
        );
        if (!found) onUndone();
        // 新しい内容で、確かめ直してもらう
        if (found === 'changed') ask();
        return found;
      }}
    />
  );
}
type Editable = Parameters<typeof undoPlan>[0];

function UndoQuestion({
  product,
  plan: { groups, left },
  disabled,
  onClose,
  action,
}: Asked & Pick<Parameters<typeof Question>[0], 'disabled' | 'onClose' | 'action'>) {
  const { rows } = changedRows(product, useAmountsHidden(), useTargetName());
  const keys = new Set(keysOfGroups(groups));
  const back = rows.filter(({ key }) => keys.has(key));
  const reasons = [...new Set(left.map(({ problem }) => problem))];
  return (
    <Question
      question={
        groups.length === 0
          ? '戻せるものがありません。'
          : `${back.length > 1 ? `次の ${String(back.length)} 件を、` : ''}エージェントが変える前の内容に戻しますか？`
      }
      answer="戻す"
      disabled={disabled || groups.length === 0}
      problemText={problemTextFor(product)}
      {...{ onClose, action }}
    >
      {reasons.length > 0 && (
        <div className="stack" role="group" aria-label="戻せないもの">
          <p>
            <strong>戻せないもの</strong>
          </p>
          <ul className="changes">
            {reasons.map((problem) => (
              <li key={problem}>
                <p>
                  {namesIn(
                    product,
                    rows,
                    left.filter((each) => each.problem === problem),
                  )}
                </p>
                <p className="aside">{UNDO_PROBLEMS[problem]}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {back.length > 0 && (
        <ul className="changes changes-after" aria-label="戻した後">
          {back.map((row) => (
            <li key={row.key}>
              <p className="change-title">
                <strong>{row.title}</strong>
              </p>
              <AfterUndo row={row} />
            </li>
          ))}
        </ul>
      )}
    </Question>
  );
}

/** 戻した後の値 */
function AfterUndo({ row: { tag, before, now, notes } }: { row: ChangedRow }) {
  const isRemoved = tag === '追加';
  const text = isRemoved ? now : before;
  return (
    <>
      {isRemoved && <p>消します</p>}
      {tag === '削除' && <p>足し直します</p>}
      {text !== undefined && (
        <dl>
          <div>
            <dt>{isRemoved ? 'いま' : '戻した後'}</dt>
            <dd>{text}</dd>
          </div>
        </dl>
      )}
      {notes.map((note) => (
        <p key={note} className="aside">
          {note}
        </p>
      ))}
    </>
  );
}

/** 戻せない項目の名前 */
function namesIn(
  product: ProductEntry['product'],
  rows: readonly ChangedRow[],
  groups: readonly Pick<UndoGroup, 'changes'>[],
): string {
  const names = groups.flatMap((group) => {
    const keys = keysOfGroups([group]);
    const titles = rows.filter(({ key }) => keys.includes(key)).map(({ title }) => title);
    return titles.length > 0 ? titles : [uncheckedText(product, keys)];
  });
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts]
    .map(([name, count]) => (count > 1 ? `${name}（${String(count)} 件）` : name))
    .join('、');
}
