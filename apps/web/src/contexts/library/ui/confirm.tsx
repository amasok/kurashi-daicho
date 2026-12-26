import { useEffect, useRef, useState } from 'react';
import type { WriteProblem } from '../application/state.ts';
import { ProblemText, useAction } from './parts.tsx';

/** 押したら、その場で確かめてから行う */
export function Confirm({
  label,
  name,
  question,
  answer,
  disabled,
  problemText,
  action,
}: {
  label: string;
  /** 読み上げで、どれのボタンかが分かる名前 */
  name?: string;
  question: string;
  answer: string;
  disabled: boolean;
  problemText?: (problem: WriteProblem) => string;
  /** @returns できたら null */
  action: () => Promise<WriteProblem | null>;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, problem, run] = useAction();
  const trigger = useRef<HTMLButtonElement>(null);
  const text = useRef<HTMLParagraphElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (asking) text.current?.focus();
    else if (opened.current) trigger.current?.focus();
    opened.current = asking;
  }, [asking]);
  if (!asking) {
    return (
      <button
        ref={trigger}
        type="button"
        className="button button-text button-alarm"
        aria-label={name}
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) setAsking(true);
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <div className="note stack">
      <p ref={text} tabIndex={-1}>
        {question}
      </p>
      <ProblemText problem={problem} text={problemText} />
      <div className="button-pair">
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) setAsking(false);
          }}
        >
          やめる
        </button>
        <button
          type="button"
          className="button button-main"
          aria-disabled={busy || disabled}
          onClick={() => {
            if (!disabled) run(action);
          }}
        >
          {answer}
        </button>
      </div>
      <span role="status" className="visually-hidden">
        {busy && '処理しています'}
      </span>
    </div>
  );
}
