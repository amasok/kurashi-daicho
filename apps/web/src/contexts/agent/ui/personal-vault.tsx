import type { AgentVaultSetting } from '@torisetsu/domain/agent';
import { useEffect, useState } from 'react';
import type { Connection } from '../../identity/index.ts';
import type { Agents, AgentsState } from '../application/agents.ts';
import { BLOCKED_SETTING, SETTING_PROBLEMS } from './messages.ts';
import { ProblemText } from './parts.tsx';

const SETTINGS: readonly [AgentVaultSetting, string][] = [
  ['access', 'この保管庫を、エージェントに使わせる'],
  ['people', '種類「人」も、エージェントに見せる'],
];

/** 自分だけの保管庫の、エージェントの設定。許すのは鍵を開いてから、止めるのはその場で */
export function PersonalAgents({
  agents,
  state: { vault, vaultProblem },
  connection,
  writable,
  busy,
  onAllow,
}: {
  agents: Agents;
  state: AgentsState;
  connection: Connection;
  /** 付け戻しで切り離されたアカウントでは、変えられない */
  writable: boolean;
  busy: boolean;
  onAllow: (setting: AgentVaultSetting) => void;
}) {
  const [stopping, setStopping] = useState(false);
  const online = connection === 'online';
  useEffect(() => {
    if (online) void agents.askVault();
  }, [agents, online]);
  if (!vault) return null;
  const blocked = writable ? BLOCKED_SETTING[connection] : null;
  const disabled = busy || stopping || !online || !writable;
  return (
    <section className="stack">
      <h2 className="subheading">エージェント</h2>
      {blocked && <p className="note">{blocked}</p>}
      <ul className="rows">
        {SETTINGS.map(([setting, label]) => (
          <li key={setting}>
            <button
              type="button"
              role="switch"
              className="switch-row"
              aria-checked={vault[setting]}
              aria-disabled={disabled}
              onClick={() => {
                if (disabled) return;
                if (!vault[setting]) {
                  onAllow(setting);
                  return;
                }
                setStopping(true);
                void agents.stopVault(setting).then(() => {
                  setStopping(false);
                });
              }}
            >
              <span className="switch-text">
                <strong>{label}</strong>
              </span>
              <span className="switch" />
            </button>
          </li>
        ))}
      </ul>
      <ProblemText problem={vaultProblem} texts={SETTING_PROBLEMS} />
      <p className="aside">
        種類「人」は、許すまでエージェントに見せません。使わせる間は、呼び出しのたびに、入れたものをサーバーが読める状態になり、あなたが選んだエージェントのサービスに渡ります。
      </p>
      <span role="status" className="visually-hidden">
        {stopping && '処理しています'}
      </span>
    </section>
  );
}
