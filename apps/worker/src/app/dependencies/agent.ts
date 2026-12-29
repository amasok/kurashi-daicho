import type { SQL } from 'drizzle-orm';
import type { AgentDependencies } from '../../contexts/agent/application/ports.ts';
import { agentRestStore } from '../../contexts/agent/infrastructure/rest-store.ts';
import { agentTokenStore } from '../../contexts/agent/infrastructure/token-store.ts';
import {
  authKeyMatches,
  sessionConditions,
} from '../../contexts/identity/infrastructure/account-conditions.ts';
import { keyChange } from '../../contexts/identity/infrastructure/key-change.ts';
import {
  countOperation,
  memberOf,
  WEIGHTS,
  withinLimit,
} from '../../contexts/household/infrastructure/conditions.ts';
import { agentUseStore } from '../../contexts/agent/infrastructure/use-store.ts';
import { agentVaultStore } from '../../contexts/agent/infrastructure/vault-setting-store.ts';
import {
  addSharedAgentWraps,
  agentSettingOf,
  setAgentSetting,
  sharedAgentWrapsHeld,
  sharedVaultsHeldBy,
  sharedVaultsOpenable,
} from '../../contexts/vault/infrastructure/agent-access.ts';
import {
  addAgentWrap,
  agentWrapHeld,
  personalVaultOf,
  personalVaultOpenable,
  removeAgentWraps,
} from '../../contexts/vault/infrastructure/vault-store.ts';
import { readAgentSettings, readHouseholdSettings } from '../settings.ts';

/** agent のポートに実装をつなぐ。identity・vault・household の表に書く文は、それぞれが組み立てる */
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
    sharedVaultsOpenable: sharedVaultsOpenable(memberOf),
    addSharedAgentWraps,
    sharedAgentWrapsHeld,
    sharedVaultsHeldBy,
  };
  const { weightPerDay } = readHouseholdSettings(env);
  const settings = {
    ...sessionConditions,
    authKeyMatches,
    personalVaultOf,
    agentSettingOf,
    setAgentSetting,
    // 共有の保管庫の設定と、同じ重さで一緒に数える
    withinLimit: (at: number) => withinLimit(WEIGHTS.change, weightPerDay, at),
    countOperation: (d1: D1Database, at: number, outcome: SQL) =>
      countOperation(d1, WEIGHTS.change, at, outcome),
  };
  return {
    tokens: agentTokenStore(env.DB, access, createsPerDay),
    rest: agentRestStore(env.DB, { ...settings, personalVaultOpenable }),
    uses: agentUseStore(env.DB),
    vault: agentVaultStore(env.DB, settings),
    creatable,
    now,
  };
}
