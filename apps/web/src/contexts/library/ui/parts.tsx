import { DOCUMENT_TYPES, type DocumentType, type WarrantyState } from '@torisetsu/domain/library';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { WriteProblem } from '../application/state.ts';
import { DOCUMENT_NAMES, problemText } from './messages.ts';
import { Icon } from './pictures.tsx';

/** 画面の見出し。画面が替わったことが読み上げで分かるように、出たときにここへ移る */
export function Heading({
  className = 'heading',
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // 戻ってきたときに、前に見ていた所から動かさない
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <h1 className={className} tabIndex={-1} ref={heading}>
      {children}
    </h1>
  );
}

export function BackBar({
  title,
  onBack,
  children,
}: {
  title?: ReactNode;
  onBack: () => void;
  /** 右の端に置くもの */
  children?: ReactNode;
}) {
  return (
    <header className="back-bar">
      <button type="button" aria-label="戻る" onClick={onBack}>
        <Icon name="back" size={26} />
      </button>
      <div className="grow">{title}</div>
      {children}
    </header>
  );
}

/** 直すものが、もうない */
export function NotFound({ text, onBack }: { text: string; onBack: () => void }) {
  return (
    <>
      <BackBar onBack={onBack} />
      <main className="column screen">
        <Heading>{text}</Heading>
      </main>
    </>
  );
}

/** 出たときに読み上げられるように、いつも置いておく */
export function ProblemText({
  id,
  problem,
  text = problemText,
}: {
  id?: string;
  problem: WriteProblem | null;
  text?: ((problem: WriteProblem) => string) | undefined;
}) {
  return (
    <div id={id} role="alert">
      {problem && <p className="problem">{text(problem)}</p>}
    </div>
  );
}

/** 書類の種類を選ぶ */
export function TypeChoice({
  type,
  onChoose,
}: {
  type: DocumentType;
  onChoose: (type: DocumentType) => void;
}) {
  return (
    <fieldset className="orders">
      <legend className="visually-hidden">書類の種類</legend>
      {DOCUMENT_TYPES.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === type}
          onClick={() => {
            onChoose(option);
          }}
        >
          {DOCUMENT_NAMES[option]}
        </button>
      ))}
    </fieldset>
  );
}

/** 保証の印 */
export function Stamp({ state, size }: { state: WarrantyState; size: 'small' | 'large' }) {
  const { phase, daysLeft } = state;
  const [first, second] =
    phase === 'expiring'
      ? ['あと', `${String(daysLeft)}日`]
      : ['保証', phase === 'active' ? '有効' : '終了'];
  return (
    <div className="stamp" data-size={size} data-phase={phase}>
      <span>{first}</span>
      <span>{second}</span>
    </div>
  );
}

/** まだこの画面が出ているか。待つ間にほかの画面へ移っていたら、引き戻さない */
export function useShown(): () => boolean {
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return () => shown.current;
}

/** 押している間の、2 度押しを防ぐ */
export function useAction(): [
  busy: boolean,
  problem: WriteProblem | null,
  run: (action: () => Promise<WriteProblem | null>) => void,
] {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<WriteProblem | null>(null);
  const run = (action: () => Promise<WriteProblem | null>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProblem(null);
    void action()
      .catch((): WriteProblem => 'trouble')
      .then((found) => {
        running.current = false;
        setBusy(false);
        setProblem(found);
      });
  };
  return [busy, problem, run];
}
