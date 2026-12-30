import type { ReactNode } from 'react';
import type { AgentsState } from '../application/agents.ts';

/** 鍵を変えた後の画面に出す、つないでいるエージェントの案内。1 つもなければ出さない */
export function StillConnected({ state, action }: { state: AgentsState; action: ReactNode }) {
  const { list } = state;
  if (typeof list !== 'object' || list.agents.length === 0) return null;
  return (
    <div className="note stack">
      <p>
        AI のエージェントを <strong>{list.agents.length} つ</strong>
        つないでいます。いまの変更では止まらず、つながったままです。心当たりのないものがあれば、止めてください。
      </p>
      {action}
    </div>
  );
}
