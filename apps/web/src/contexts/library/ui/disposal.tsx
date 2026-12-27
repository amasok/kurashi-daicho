import { type CalendarDate, parseCalendarDate } from '@torisetsu/domain/library';
import { useEffect, useId, useRef, useState } from 'react';
import type { Library } from '../application/library.ts';
import type { ProductEntry } from '../application/state.ts';
import { Confirm } from './confirm.tsx';
import { FIRST_DAY, ITEM_NAMES, problemTextFor } from './messages.ts';
import { ProblemText, useAction } from './parts.tsx';

/** 製品を手放したことにする。押すと、その場で日付を聞く */
export function Dispose({
  library,
  entry,
  today,
  disabled,
  onDone,
}: {
  library: Library;
  entry: ProductEntry;
  today: CalendarDate;
  disabled: boolean;
  onDone: () => void;
}) {
  const [date, setDate] = useState<string>(today);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const problemId = useId();
  const problemOf = problemTextFor(entry.product);
  return (
    <Confirm
      label="手放した"
      alarming={false}
      question="ふだんの一覧と期限から外して、「手放したもの」に移します。いつでも戻せます。"
      answer="移す"
      disabled={disabled}
      problemId={problemId}
      problemText={(problem) =>
        problem === 'invalid'
          ? '手放した日を、今日までの日付で入れてください。'
          : problemOf(problem)
      }
      onOpen={() => {
        setDate(today);
        setInvalid(false);
      }}
      action={async () => {
        const disposedOn = parseCalendarDate(date);
        // 途中まで打った日付は値が空になるので、欄にも聞く
        const wrong = !disposedOn || input.current?.validity.valid === false;
        setInvalid(wrong);
        if (wrong) {
          input.current?.focus();
          return 'invalid';
        }
        const problem = await library.dispose(entry, disposedOn);
        if (!problem) onDone();
        return problem;
      }}
    >
      <div className="field">
        <label htmlFor={id}>{ITEM_NAMES.disposedOn}</label>
        <input
          ref={input}
          id={id}
          type="date"
          autoComplete="off"
          min={FIRST_DAY}
          max={today}
          value={date}
          aria-invalid={invalid}
          aria-describedby={invalid ? problemId : undefined}
          onChange={({ target }) => {
            setDate(target.value);
          }}
        />
      </div>
    </Confirm>
  );
}

/** 手放した製品を、一覧に戻す */
export function TakeBack({
  library,
  entry,
  disabled,
  onDone,
}: {
  library: Library;
  entry: ProductEntry;
  disabled: boolean;
  onDone: () => void;
}) {
  const [busy, problem, run] = useAction();
  return (
    <div className="stack">
      <ProblemText problem={problem} text={problemTextFor(entry.product)} />
      <button
        type="button"
        className="button"
        aria-disabled={disabled || busy}
        onClick={() => {
          if (disabled) return;
          run(async () => {
            const found = await library.dispose(entry, null);
            if (!found) onDone();
            return found;
          });
        }}
      >
        一覧に戻す
      </button>
    </div>
  );
}

/** 移した結果。押したボタンは消えるので、フォーカスをここへ移す */
export function MovedNotice({ text }: { text: string | null }) {
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (text !== null) notice.current?.focus();
  }, [text]);
  return (
    <div role="status">
      {text !== null && (
        <p ref={notice} tabIndex={-1} className="note">
          {text}
        </p>
      )}
    </div>
  );
}
