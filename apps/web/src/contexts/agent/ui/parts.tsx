import { type ReactNode, useEffect, useRef } from 'react';
import type { AgentErrorCode } from '../application/ports.ts';
import { PROBLEMS } from './messages.ts';

// コンテキストの間では、画面の部品を分け合わない

const ICONS = {
  back: <path d="M15 5l-7 7 7 7" />,
  add: <path d="M12 5v14M5 12h14" />,
  check: <path d="M5 12.5l5 5 9-11" />,
  pause: <path d="M8 5v14M16 5v14" />,
  play: <path d="M7 5l12 7-12 7z" />,
  agent: (
    <>
      <path d="M5 6h14v10h-7l-4 4v-4H5z" />
      <path d="M9 11h.01M15 11h.01" />
    </>
  ),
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
  problem: AgentErrorCode | null;
  texts?: Record<AgentErrorCode, string>;
}) {
  return (
    <div id={id} role="alert">
      {problem && <p className="problem">{texts[problem]}</p>}
    </div>
  );
}
