import { canInHousehold } from '@torisetsu/domain/household';
import type { AgentsState } from '../contexts/agent/index.ts';
import type { AgentVault } from '../contexts/agent/ui/agent-screens.tsx';
import { AGENTS_PATH } from '../contexts/agent/ui/navigation.ts';
import type { HouseholdState } from '../contexts/household/index.ts';
import { canUseAgents } from '../contexts/household/ui/agent-settings.tsx';
import { sharedVaultName, vaultTitle } from '../contexts/household/ui/messages.ts';
import { Link } from './link.tsx';

/** エージェントをつなぐときに選べる、鍵を開いてある共有の保管庫 */
export function agentVaults({ list }: HouseholdState): readonly AgentVault[] {
  if (typeof list !== 'object') return [];
  return list.households
    .filter(({ keys }) => keys === 'open')
    .map((household) => {
      const { id, name, role, members } = household;
      const self = members.find(({ isSelf }) => isSelf);
      return {
        id,
        name: name === null ? vaultTitle(household) : sharedVaultName(name),
        isAllowed: self !== undefined && canUseAgents(household, self),
        canChange: canInHousehold(role, 'change'),
      };
    });
}

/** エージェントの機能が入っているか。まだ聞けていなければ、出さない */
export const usesAgents = ({ list }: AgentsState): boolean =>
  typeof list === 'object' && list.creatable;

/** 許されているのに、その保管庫を使えるエージェントがない。鍵を入れ替えた後も、こうなる */
export function AgentNote({ state: { list }, vaultId }: { state: AgentsState; vaultId: string }) {
  if (typeof list !== 'object' || !list.creatable) return null;
  if (list.agents.some(({ sharedVaultIds }) => sharedVaultIds.includes(vaultId))) return null;
  return (
    <div className="note">
      <p>
        あなたのエージェントは、まだこの保管庫を使えません。この保管庫を選んで、つないでください。鍵を入れ替えた後は、作り直しが要ります。
      </p>
      <p className="text">
        <Link to={AGENTS_PATH}>AI のエージェントを見る</Link>
      </p>
    </div>
  );
}
