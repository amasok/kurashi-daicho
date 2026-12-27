import type { AgentDependencies } from '../../contexts/agent/application/ports.ts';
import { agentTokenStore } from '../../contexts/agent/infrastructure/token-store.ts';
import {
  authKeyMatches,
  sessionConditions,
} from '../../contexts/identity/infrastructure/account-conditions.ts';
import { keyChange } from '../../contexts/identity/infrastructure/key-change.ts';
import {
  addAgentWrap,
  agentWrapHeld,
  personalVaultOpenable,
  removeAgentWraps,
} from '../../contexts/vault/infrastructure/vault-store.ts';
import { readAgentSettings } from '../settings.ts';

/** agent のポートに実装をつなぐ。identity と vault の表に書く文は、それぞれが組み立てる */
export function agentDependencies(env: Env, now: () => number): AgentDependencies {
  const { creatable, createsPerDay } = readAgentSettings(env);
  const access = {
    ...sessionConditions,
    authKeyMatches,
    keyChange,
    personalVaultOpenable,
    addAgentWrap,
    agentWrapHeld,
    removeAgentWraps,
  };
  return { tokens: agentTokenStore(env.DB, access, createsPerDay), creatable, now };
}
