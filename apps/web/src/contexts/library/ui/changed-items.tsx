import { useAmountsHidden } from './amount.tsx';
import { type ChangedRow, changedRows } from './changed-text.ts';
import { uncheckedText, UNDO_PROBLEMS } from './messages.ts';
import type { ProductEntry } from '../application/state.ts';
import { roundOfKey, undoGroups } from '@torisetsu/domain/library';
import { type ReactNode, useMemo } from 'react';
import { useTargetName } from './target-name.ts';
import { UndoButton, type UndoProps } from './undo.tsx';

/** はじめから出す数。毎日の更新で増えても、「合っています」まで遠くならないようにする */
const SHOWN = 8;
/** これより長い文は、変わった所のあたりだけを出し、全文は畳む */
const LONG = 120;
const AROUND = 16;

/** エージェントが変えた項目を、前といまを並べて出す */
export function ChangedItems({
  product,
  undo,
}: {
  product: ProductEntry['product'];
  /** 1 つの組だけを戻すボタンを出す */
  undo: UndoProps;
}) {
  const { rows, unknown, unreadable, isNew } = changedRows(
    product,
    useAmountsHidden(),
    useTargetName(),
  );
  // 足さずに済ませた再投資には、前の内容がない
  const hasUnknown = unknown.some((key) => roundOfKey(key) === undefined);
  const named = [...unknown, ...unreadable];
  const blocks = useBlocks(product, rows);
  const more = rows.length - blocks.first.reduce((sum, each) => sum + each.rows.length, 0);
  const isSingle = blocks.groups < 2;
  const listOf = (shown: readonly Block[]) => <Blocks {...{ blocks: shown, undo, isSingle }} />;
  return (
    <>
      {listOf(blocks.first)}
      {more > 0 && (
        <details className="more-fields">
          <summary>ほかの変わった所 {more} 件を見る</summary>
          {listOf(blocks.more)}
        </details>
      )}
      {named.length > 0 && (
        <p>
          {isNew ? '入れた項目' : '入れたか、変えた項目'}：{uncheckedText(product, named)}
          {hasUnknown && !isNew && (
            <>
              <br />
              前の内容は残っていません。
            </>
          )}
        </p>
      )}
    </>
  );
}

/** 一緒に戻すもの */
interface Block {
  readonly keys: readonly string[];
  readonly rows: readonly ChangedRow[];
  /** 戻せるか、戻せないわけ。前と同じ内容になっているものは、どちらも出さない */
  readonly undo: 'possible' | 'same' | keyof typeof UNDO_PROBLEMS;
}

/** 変わった所を、一緒に戻す組ごとに並べる。組の中身が離れていても、はじめのものの所にまとめる */
function useBlocks(product: ProductEntry['product'], rows: readonly ChangedRow[]) {
  const groups = useMemo(() => undoGroups(product), [product]);
  const blocks: Block[] = groups.flatMap(({ changes, problem }) => {
    const keys = changes.map(({ key }) => key);
    const own = rows.filter(({ key }) => keys.includes(key));
    const isSame = changes.every(({ status }) => status === 'same');
    // 残せなかったことは、変わった所の文に出ている
    const isTold = isSame || (problem === 'lost' && own.length === 1);
    return own.length === 0
      ? []
      : [{ keys, rows: own, undo: isTold ? 'same' : (problem ?? 'possible') }];
  });
  const grouped = new Set(blocks.flatMap(({ keys }) => keys));
  // 手放したものなどには、戻すことを出さない
  const plain = rows
    .filter(({ key }) => !grouped.has(key))
    .map((row): Block => ({ keys: [row.key], rows: [row], undo: 'same' }));
  const all = [...blocks, ...plain].sort(
    (a, b) => rows.indexOf(a.rows[0] as ChangedRow) - rows.indexOf(b.rows[0] as ChangedRow),
  );
  const end = all.findIndex(
    (_, index) => index > 0 && all.slice(0, index + 1).flatMap((each) => each.rows).length > SHOWN,
  );
  const first = end < 0 ? all : all.slice(0, end);
  return { first, more: all.slice(first.length), groups: groups.length };
}

const Blocks = ({
  blocks,
  undo,
  isSingle,
}: {
  blocks: readonly Block[];
  undo: UndoProps;
  /** 1 つだけなら、下の「元に戻す」と同じなので、ボタンを並べない */
  isSingle: boolean;
}) =>
  blocks.length > 0 && (
    <ul className="changes">
      {blocks.map(({ keys, rows, undo: state }) => {
        const [only] = rows;
        const isGroup = rows.length > 1;
        const title = only ? `${only.title}${isGroup ? 'など' : ''}` : '';
        const way =
          state === 'same' || (state === 'possible' && isSingle) ? null : state === 'possible' ? (
            <UndoButton
              {...undo}
              only={keys}
              label={isGroup ? 'これらを元に戻す' : 'これだけ元に戻す'}
              name={`${title}を、元に戻す`}
            />
          ) : (
            <p className="aside">{UNDO_PROBLEMS[state]}</p>
          );
        if (only && !isGroup) return <Row key={only.key} row={only} way={way} />;
        return (
          <li key={keys.join(' ')}>
            <p className="aside">次の {rows.length} 件は、合わせて 1 つの変更です。</p>
            <ul className="changes">
              {rows.slice(0, SHOWN).map((row) => (
                <Row key={row.key} row={row} />
              ))}
            </ul>
            {rows.length > SHOWN && (
              <details className="more-fields">
                <summary>残りの {rows.length - SHOWN} 件を見る</summary>
                <ul className="changes">
                  {rows.slice(SHOWN).map((row) => (
                    <Row key={row.key} row={row} />
                  ))}
                </ul>
              </details>
            )}
            {way}
          </li>
        );
      })}
    </ul>
  );

const Row = ({
  row: { title, tag, before, now, notes },
  way,
}: {
  row: ChangedRow;
  /** 戻すボタンか、戻せないわけ */
  way?: ReactNode;
}) => (
  <li>
    <p className="change-title">
      <strong>{title}</strong>
      {tag && <span className="change-tag">{tag}</span>}
    </p>
    {(before !== undefined || now !== undefined) && (
      <dl>
        {before !== undefined && <Passage name="前" text={before} other={now} />}
        {now !== undefined && <Passage name="いま" text={now} other={before} />}
      </dl>
    )}
    {notes.map((note) => (
      <p key={note} className="aside">
        {note}
      </p>
    ))}
    {way}
  </li>
);

function Passage({
  name,
  text,
  other = '',
}: {
  name: string;
  text: string;
  other: string | undefined;
}) {
  const short = excerptOf(text, other);
  return (
    <div>
      <dt>{name}</dt>
      <dd>
        {short}
        {short !== text && (
          <details>
            <summary>{name}の全文を見る</summary>
            {text}
          </details>
        )}
      </dd>
    </div>
  );
}

/** 長い文は、もう片方と違い始める所の少し前から出す */
export function excerptOf(text: string, other: string): string {
  const [letters, others] = [Array.from(text), Array.from(other)];
  if (letters.length <= LONG) return text;
  const found = letters.findIndex((letter, index) => letter !== others[index]);
  // もう片方が、この文に続きを足しただけなら、終わりを出す
  const start = Math.max(0, (found < 0 ? letters.length : found) - AROUND);
  const end = start + LONG;
  const shown = letters.slice(start, end).join('').trim();
  return `${start > 0 ? '…' : ''}${shown}${end < letters.length ? '…' : ''}`;
}
