import { useAmountsHidden } from './amount.tsx';
import { type ChangedRow, changedRows } from './changed-text.ts';
import { uncheckedText } from './messages.ts';
import type { ProductEntry } from '../application/state.ts';
import { roundOfKey } from '@torisetsu/domain/library';

/** はじめから出す数。毎日の更新で増えても、「合っています」まで遠くならないようにする */
const SHOWN = 8;
/** これより長い文は、変わった所のあたりだけを出し、全文は畳む */
const LONG = 120;
const AROUND = 16;

/** エージェントが変えた項目を、前といまを並べて出す */
export function ChangedItems({ product }: { product: ProductEntry['product'] }) {
  const { rows, unknown, unreadable, isNew } = changedRows(product, useAmountsHidden());
  // 足さずに済ませた再投資には、前の内容がない
  const hasUnknown = unknown.some((key) => roundOfKey(key) === undefined);
  const named = [...unknown, ...unreadable];
  const more = rows.slice(SHOWN);
  return (
    <>
      <Rows rows={rows.slice(0, SHOWN)} />
      {more.length > 0 && (
        <details className="more-fields">
          <summary>ほかの変わった所 {more.length} 件を見る</summary>
          <Rows rows={more} />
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

const Rows = ({ rows }: { rows: readonly ChangedRow[] }) =>
  rows.length > 0 && (
    <ul className="changes">
      {rows.map(({ key, title, tag, before, now, notes }) => (
        <li key={key}>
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
        </li>
      ))}
    </ul>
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
