import { MAX_HOUSEHOLD_NAME_LENGTH } from '@torisetsu/domain/household';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { HouseholdErrorCode } from '../application/ports.ts';
import type { Member } from '../application/state.ts';
import { confirmedText, PROBLEMS } from './messages.ts';

// コンテキストの間では、画面の部品を分け合わない

const ICONS = {
  back: <path d="M15 5l-7 7 7 7" />,
  add: <path d="M12 5v14M5 12h14" />,
  forward: <path d="M9 5l7 7-7 7" />,
} satisfies Record<string, ReactNode>;

export function Icon({ name, size = 22 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICONS[name]}
    </svg>
  );
}

/** 画面の見出し。画面が替わったことが読み上げで分かるように、出たときにここへ移る */
export function Heading({ children }: { children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <h1 className="heading" tabIndex={-1} ref={heading}>
      {children}
    </h1>
  );
}

export function BackBar({ title, onBack }: { title: ReactNode; onBack: () => void }) {
  return (
    <header className="back-bar">
      <button type="button" aria-label="戻る" onClick={onBack}>
        <Icon name="back" size={26} />
      </button>
      <div>{title}</div>
    </header>
  );
}

/** 出たときに読み上げられるように、いつも置いておく */
export function ProblemText({
  id,
  problem,
  texts = PROBLEMS,
}: {
  id?: string;
  problem: HouseholdErrorCode | null;
  texts?: Record<HouseholdErrorCode, string>;
}) {
  return (
    <div id={id} role="alert">
      {problem && <p className="problem">{texts[problem]}</p>}
    </div>
  );
}

/** 名前を 1 つ入れる欄 */
export function NameField({
  label,
  note,
  placeholder,
  value,
  invalid,
  onChange,
}: {
  label: string;
  note?: string;
  /** 名前の例 */
  placeholder?: string;
  value: string;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={value}
        placeholder={placeholder}
        maxLength={MAX_HOUSEHOLD_NAME_LENGTH}
        autoComplete="off"
        aria-invalid={invalid}
        aria-describedby={note ? `${id}-note ${id}-problem` : `${id}-problem`}
        onChange={({ target }) => {
          onChange(target.value);
        }}
      />
      {note && (
        <p id={`${id}-note`} className="aside">
          {note}
        </p>
      )}
      <div id={`${id}-problem`} role="alert">
        {invalid && <p className="problem">{label}を入れてください。</p>}
      </div>
    </div>
  );
}

/** 押したら、その場で確かめてから行うボタン */
export function ConfirmButton({
  label,
  name,
  question,
  confirm,
  disabled,
  action,
}: {
  label: string;
  /** 読み上げの名前。どれのことかが分かるように */
  name: string;
  question: string;
  confirm: string;
  disabled: boolean;
  action: () => Promise<HouseholdErrorCode | null>;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<HouseholdErrorCode | null>(null);
  const text = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (asking) text.current?.focus();
  }, [asking]);
  if (!asking) {
    return (
      <button
        type="button"
        className="button button-stop"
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
    <div className="stack">
      <p ref={text} tabIndex={-1}>
        {question}
      </p>
      <ProblemText problem={problem} />
      <div className="button-pair">
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) setAsking(false);
          }}
        >
          戻る
        </button>
        <button
          type="button"
          className="button button-stop"
          aria-disabled={busy || disabled}
          onClick={() => {
            if (busy || disabled) return;
            setBusy(true);
            setProblem(null);
            void action().then((found) => {
              setBusy(false);
              setProblem(found);
            });
          }}
        >
          {confirm}
        </button>
      </div>
      <span role="status" className="visually-hidden">
        {busy && '処理しています'}
      </span>
    </div>
  );
}

/** 確かめたときの名前。いまの名前と同じで、ほかに同じ名前の人もいなければ、何も出さない */
export function ConfirmedName({
  member,
  members,
}: {
  member: Member;
  /** その保管庫の全員 */
  members: readonly Member[];
}) {
  const text = confirmedText(member, members);
  return text && <span className="confirmed-name">{text}</span>;
}
