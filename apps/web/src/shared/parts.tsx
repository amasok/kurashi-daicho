import { type ReactNode, useEffect, useRef } from 'react';

// どのコンテキストの言葉も知らない、画面の部品。置くのは、変えるときに、使う所を必ず一緒に変えるものだけ。
// 違う形が要る所は、ここに条件を足さず、自分の parts.tsx に書く

/** 印の枠。中の絵は、使う所が決める。飾りなので、読み上げない */
export function IconFrame({ size = 22, children }: { size?: number; children: ReactNode }) {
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
      {children}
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
        <IconFrame size={26}>
          <path d="M15 5l-7 7 7 7" />
        </IconFrame>
      </button>
      <div>{title}</div>
    </header>
  );
}
