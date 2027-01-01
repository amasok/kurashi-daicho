import type { HouseholdDependencies } from '../../contexts/household/application/ports.ts';
import type { DepartureAccess } from '../../contexts/household/infrastructure/conditions.ts';
import { agentSettingStore } from '../../contexts/household/infrastructure/agent-setting-store.ts';
import { directInviteStore } from '../../contexts/household/infrastructure/direct-invite-store.ts';
import { handoverStore } from '../../contexts/household/infrastructure/handover-store.ts';
import { householdStore } from '../../contexts/household/infrastructure/household-store.ts';
import { inviteStore } from '../../contexts/household/infrastructure/invite-store.ts';
import { memberStore } from '../../contexts/household/infrastructure/member-store.ts';
import { takeoverStore } from '../../contexts/household/infrastructure/takeover-store.ts';
import { tokensOf } from '../../contexts/agent/infrastructure/token-store.ts';
import {
  accountAttached,
  authKeyMatches,
  detachedByOf,
  sessionConditions,
} from '../../contexts/identity/infrastructure/account-conditions.ts';
import { addKeyPair, keyPairUsable } from '../../contexts/identity/infrastructure/key-pairs.ts';
import { addNotice, removeNotices } from '../../contexts/identity/infrastructure/notice-store.ts';
import { latestChange, productsIn } from '../../contexts/library/infrastructure/conditions.ts';
import {
  hasLiveProducts,
  moveOwnership,
  releaseRecords,
} from '../../contexts/library/infrastructure/ownership.ts';
import {
  agentSettingOf,
  setAgentSetting,
} from '../../contexts/vault/infrastructure/agent-access.ts';
import {
  addHouseholdVault,
  addMemberWrap,
  deleteHouseholdVaults,
  keyVersionOf,
  keyWrapOf,
  previousKeysOf,
  putSharedWrap,
  removeHouseholdWraps,
  removeMemberWrap,
  rotateKey,
  vaultExists,
} from '../../contexts/vault/infrastructure/vault-store.ts';
import { readHouseholdSettings } from '../settings.ts';

/** 人が出るときに書く文。アカウントの片付け (cleanup.ts) も使う */
export const DEPARTURE_ACCESS: DepartureAccess = {
  rotateKey,
  removeHouseholdWraps,
  tokensOf,
  moveOwnership,
  releaseRecords,
  deleteHouseholdVaults,
  hasLiveProducts,
};

/** household のポートに実装をつなぐ。identity と vault の表に書く文は、それぞれが組み立てる */
export function householdDependencies(env: Env, now: () => number): HouseholdDependencies {
  const { enabled, weightPerDay } = readHouseholdSettings(env);
  const access = {
    ...sessionConditions,
    accountAttached,
    authKeyMatches,
    keyPairUsable,
    addKeyPair,
    addNotice,
    removeNotices,
    vaultExists,
    keyVersionOf,
    keyWrapOf,
    addHouseholdVault,
    addMemberWrap,
    putSharedWrap,
    removeMemberWrap,
    latestChange,
    productsIn,
    previousKeysOf,
    agentSettingOf,
    setAgentSetting,
    detachedByOf,
    ...DEPARTURE_ACCESS,
  };
  return {
    households: householdStore(env.DB, access, { weightPerDay }),
    members: memberStore(env.DB, access, { weightPerDay }),
    invites: inviteStore(env.DB, access, { weightPerDay }),
    directInvites: directInviteStore(env.DB, access, { weightPerDay }),
    handovers: handoverStore(env.DB, access, { weightPerDay }),
    takeovers: takeoverStore(env.DB, access, { weightPerDay }),
    agents: agentSettingStore(env.DB, access, { weightPerDay }),
    enabled,
    now,
  };
}
