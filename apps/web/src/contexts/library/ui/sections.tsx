import type { CalendarDate } from '@torisetsu/domain/library';
import type { ProductEntry } from '../application/state.ts';
import type { ScreenProps } from './library-screens.tsx';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { Navigation } from './navigation.ts';
import { Icon } from './pictures.tsx';

export type SectionProps = Pick<ScreenProps, 'library' | 'navigation'> & {
  entry: ProductEntry;
  today: CalendarDate;
  disabled: boolean;
  /** 「見るだけ」の保管庫のもの。押せないボタンも出さない */
  viewOnly: boolean;
};

/** 見出しと、右の端に置くもの */
export function SectionHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="section-head">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

/** 小さな入力の枠を 1 つだけ開き、閉じたら、開いたボタン (`data-panel`) へフォーカスを戻す */
export function usePanel<Name extends string>() {
  const [panel, setPanel] = useState<Name | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const returning = useRef<Name | null>(null);
  useEffect(() => {
    if (panel !== null || returning.current === null) return;
    card.current?.querySelector<HTMLButtonElement>(`[data-panel='${returning.current}']`)?.focus();
    returning.current = null;
  }, [panel]);
  const change = (next: Name | null, { returns = true } = {}) => {
    returning.current = next === null && returns ? panel : null;
    setPanel(next);
  };
  return [card, panel, change] as const;
}

/** 更新したか、買った結果。押したボタンは消えるので、フォーカスをここへ移す */
export function Done({
  text,
  Tick,
}: {
  text: string | null;
  /** 「やった」の結果にだけ付ける、チェックの印 */
  Tick?: Navigation['Tick'] | undefined;
}) {
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (text !== null) notice.current?.focus();
  }, [text]);
  return (
    <div role="status">
      {text !== null && (
        <p ref={notice} tabIndex={-1} className="note">
          {Tick && <Tick />}
          {text}
        </p>
      )}
    </div>
  );
}

/** 記録の 1 行。直せるときは、押すと直す画面へ移る */
export function HistoryRow({
  to,
  Link,
  title,
  details = [],
  amount,
  isNamed = false,
  mark,
}: {
  to: string | null;
  Link: SectionProps['navigation']['Link'];
  title: string;
  details?: readonly ReactNode[];
  amount?: ReactNode;
  /** 押すと直せることを、文で出す */
  isNamed?: boolean;
  /** 左の端に置く絵 */
  mark?: ReactNode;
}) {
  const row = (
    <>
      {mark}
      <div>
        <strong>{title}</strong>
        {details.map((detail, index) => (
          <span key={index}>{detail}</span>
        ))}
      </div>
      {amount && <strong className="row-amount">{amount}</strong>}
    </>
  );
  return (
    <li>
      {to === null ? (
        row
      ) : (
        <Link to={to}>
          {row}
          {isNamed ? <span className="row-hint">直す</span> : <Icon name="forward" size={20} />}
        </Link>
      )}
    </li>
  );
}
