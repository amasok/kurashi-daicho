import { type ReactNode, useEffect, useId, useRef } from 'react';
import type { Problem } from '../application/state.ts';
import { PROBLEMS } from './messages.ts';
import { Icon } from './pictures.tsx';

/** 画面の見出し。画面が替わったことが読み上げで分かるように、出たときにここへ移る */
export function Heading({ children }: { children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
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

/** 失敗を伝える。出たときに読み上げられるように、いつも置いておく */
export function ProblemText({ id, problem }: { id?: string; problem: Problem | null }) {
  return (
    <div id={id} role="alert">
      {problem && <p className="problem">{PROBLEMS[problem]}</p>}
    </div>
  );
}

/** 待っている間も押せる見た目を残し、フォーカスを失わせない。2 度押しは application が防ぐ */
export function MainButton({
  busy,
  disabled = false,
  children,
}: {
  busy: boolean;
  /** 待っているのではなく、いまは押せない */
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <button
        type="submit"
        className="button button-main"
        aria-busy={busy}
        aria-disabled={busy || disabled}
      >
        {children}
      </button>
      <span role="status" className="visually-hidden">
        {busy && '処理しています'}
      </span>
    </>
  );
}

/** 登録の進み具合。最後のパスキーは、使える端末だけに出す */
export function Steps({ current, total }: { current: number; total: number }) {
  return (
    <div
      className="column steps"
      role="img"
      aria-label={`${String(total)} つのうち ${String(current)} つ目`}
    >
      {Array.from({ length: total }, (_, index) => (
        <span key={index} data-done={index < current} />
      ))}
    </div>
  );
}

export function RememberChoice({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="choice">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        aria-describedby={`${id}-note`}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      <div>
        <label htmlFor={id}>この端末を覚える</label>
        <p id={`${id}-note`}>{children}</p>
      </div>
    </div>
  );
}

/**
 * 1 文字ずつの枠に見せる入力欄。本物の入力欄は 1 つだけにして、
 * 貼り付け・メールからの自動入力・読み上げがそのまま効くようにする。
 */
export function CharacterField({
  label,
  length,
  value,
  clean = (text) => text.normalize('NFKC').replace(/\s/g, '').toUpperCase(),
  onChange,
  problemId,
  invalid,
  input,
}: {
  label: string;
  length: number;
  value: string;
  /** 打たれた文字を、枠に見せる形にする */
  clean?: (text: string) => string;
  onChange: (value: string) => void;
  problemId: string;
  invalid: boolean;
  input: Pick<
    React.ComponentProps<'input'>,
    'autoComplete' | 'inputMode' | 'autoCapitalize' | 'name'
  >;
}) {
  const characters = Array.from(clean(value));
  return (
    <div className="characters" data-length={length}>
      <input
        {...input}
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={problemId}
        autoCorrect="off"
        spellCheck={false}
        value={value}
        onChange={({ target, nativeEvent }) => {
          // 日本語入力の変換の途中で書き換えると、文字が重なる
          const composing = nativeEvent instanceof InputEvent && nativeEvent.isComposing;
          onChange(composing ? target.value : clean(target.value));
        }}
        onCompositionEnd={(event) => {
          onChange(clean(event.currentTarget.value));
        }}
      />
      {Array.from({ length }, (_, index) => (
        <span
          key={index}
          aria-hidden="true"
          className="character"
          data-filled={index < characters.length}
          data-next={index === Math.min(characters.length, length - 1)}
        >
          {characters[index]}
        </span>
      ))}
    </div>
  );
}
