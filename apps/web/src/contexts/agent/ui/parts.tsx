import type { ReactNode } from 'react';
import type { AgentErrorCode } from '../application/ports.ts';
import { IconFrame } from '../../../shared/parts.tsx';
import { PROBLEMS } from './messages.ts';

// コンテキストの間で分け合う部品は、shared/ にあるものだけ
export { BackBar, Heading } from '../../../shared/parts.tsx';

const ICONS = {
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

export const Icon = ({ name, size = 22 }: { name: keyof typeof ICONS; size?: number }) => (
  <IconFrame size={size}>{ICONS[name]}</IconFrame>
);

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
