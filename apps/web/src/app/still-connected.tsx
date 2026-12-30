import { useEffect, useSyncExternalStore } from 'react';
import type { Agents } from '../contexts/agent/index.ts';
import { AGENTS_PATH } from '../contexts/agent/ui/navigation.ts';
import { StillConnected } from '../contexts/agent/ui/still-connected.tsx';
import type { Identity } from '../contexts/identity/index.ts';
import { goTo } from './use-path.ts';

/** 鍵を変えた後に、つないだままのエージェントの数を見せて、止める画面へ案内する */
export function StillConnectedNote({
  identity,
  agents,
  online,
}: {
  identity: Identity;
  agents: Agents;
  online: boolean;
}) {
  const state = useSyncExternalStore(agents.subscribe, agents.state);
  useEffect(() => {
    if (online) void agents.refresh();
  }, [agents, online]);
  return (
    <StillConnected
      state={state}
      action={
        <button
          type="button"
          className="button"
          onClick={() => {
            goTo(AGENTS_PATH);
            if (identity.state().view.screen !== 'open') void identity.keys.leave();
          }}
        >
          エージェントを確かめる
        </button>
      }
    />
  );
}
