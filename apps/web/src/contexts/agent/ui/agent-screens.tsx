import type { AgentLoosening } from '@torisetsu/domain/agent';
import type { Connection } from '../../identity/index.ts';
import type { Agents, AgentsState } from '../application/agents.ts';
import type { AgentInput } from '../application/sealed-token.ts';
import { AgentsScreen } from './agents.tsx';
import { ConnectingScreen, NewAgentScreen } from './connect.tsx';

export const AGENTS_PATH = '/settings/agents';
const NEW_AGENT_PATH = '/settings/agents/new';

export const isAgentPath = (path: string): boolean =>
  path === AGENTS_PATH || path === NEW_AGENT_PATH;

/** つなぐときに選べる、共有の保管庫 */
export interface AgentVault {
  readonly id: string;
  readonly name: string;
  /** オーナーが、いま自分のエージェントに許しているか */
  readonly isAllowed: boolean;
  /** 自分が「見るだけ」の人でないか */
  readonly canChange: boolean;
}

/** 設定の「AI のエージェント」から先 */
export function AgentScreens({
  agents,
  state,
  path,
  vaults,
  connection,
  writable,
  busy,
  goTo,
  onSubmit,
  onLoosen,
}: {
  agents: Agents;
  state: AgentsState;
  path: string;
  /** 鍵を開いてある、共有の保管庫 */
  vaults: readonly AgentVault[];
  connection: Connection;
  writable: boolean;
  /** 鍵を開く画面へ移っている */
  busy: boolean;
  goTo: (path: string, options?: { replace?: boolean; back?: boolean }) => void;
  onSubmit: (input: AgentInput) => void;
  /** 鍵を開いてもらって、再開するか、止まるまでの日数を長くする */
  onLoosen: (id: string, name: string, change: AgentLoosening) => void;
}) {
  const { connecting, list } = state;
  if (connecting) {
    return (
      <ConnectingScreen
        // 結果が分かったら、見出しから読み直してもらう
        key={connecting.step}
        agents={agents}
        connecting={connecting}
        endpoint={`${window.location.origin}/mcp`}
        onDone={() => {
          agents.finish();
          void agents.refresh();
          goTo(AGENTS_PATH, { replace: true });
        }}
      />
    );
  }
  // 新しくつなげないと分かっているときは、一覧だけにする
  if (path === NEW_AGENT_PATH && writable && !(typeof list === 'object' && !list.creatable)) {
    return (
      <NewAgentScreen
        agents={agents}
        state={state}
        vaults={vaults}
        connection={connection}
        busy={busy}
        onBack={() => {
          agents.discard();
          goTo(AGENTS_PATH, { replace: true });
        }}
        onSubmit={(input) => {
          agents.prepare(input);
          onSubmit(input);
        }}
      />
    );
  }
  return (
    <AgentsScreen
      agents={agents}
      state={state}
      vaults={vaults}
      connection={connection}
      writable={writable}
      busy={busy}
      onLoosen={onLoosen}
      onBack={() => {
        goTo('/settings', { back: true });
      }}
      onConnect={() => {
        goTo(NEW_AGENT_PATH);
      }}
    />
  );
}
