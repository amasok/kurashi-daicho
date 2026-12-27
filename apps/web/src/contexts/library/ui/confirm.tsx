import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { WriteProblem } from '../application/state.ts';
import { ProblemText, useAction } from './parts.tsx';

/** 押したら、その場で確かめてから行う */
export function Confirm({
  label,
  name,
  question,
  answer,
  disabled,
  problemId,
  problemText,
  alarming = true,
  onOpen,
  action,
  children,
}: {
  label: string;
  /** 読み上げで、どれのボタンかが分かる名前 */
  name?: string;
  question: string;
  answer: string;
  disabled: boolean;
  /** 入れてもらう欄と、失敗の文を結ぶ */
  problemId?: string;
  problemText?: (problem: WriteProblem) => string;
  /** 戻せない操作や、消す操作 */
  alarming?: boolean;
  /** 確かめる前に、入れてもらうものをはじめの値に戻す */
  onOpen?: () => void;
  /** @returns できたら null */
  action: () => Promise<WriteProblem | null>;
  /** 確かめるときに、入れてもらうもの */
  children?: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (!asking && opened.current) trigger.current?.focus();
    opened.current = asking;
  }, [asking]);
  if (!asking) {
    return (
      <button
        ref={trigger}
        type="button"
        className={`button button-text${alarming ? ' button-alarm' : ''}`}
        aria-label={name}
        aria-disabled={disabled}
        onClick={() => {
          if (disabled) return;
          onOpen?.();
          setAsking(true);
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <Question
      {...{ question, answer, disabled, action, children }}
      {...(problemId && { problemId })}
      {...(problemText && { problemText })}
      onClose={() => {
        setAsking(false);
      }}
    />
  );
}

/** 確かめる文と、やめるか行うかのボタン */
export function Question({
  question,
  answer,
  disabled,
  problemId,
  problemText,
  onClose,
  action,
  children,
}: Pick<
  Parameters<typeof Confirm>[0],
  'question' | 'answer' | 'disabled' | 'problemId' | 'problemText' | 'action' | 'children'
> & { onClose: () => void }) {
  const [busy, problem, run] = useAction();
  const text = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    text.current?.focus();
  }, []);
  return (
    <div className="note stack">
      <p ref={text} tabIndex={-1}>
        {question}
      </p>
      {children}
      <ProblemText {...(problemId && { id: problemId })} problem={problem} text={problemText} />
      <div className="button-pair">
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onClose();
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
