import type { HouseholdDependencies } from '../../contexts/household/application/ports.ts';
import { householdStore } from '../../contexts/household/infrastructure/household-store.ts';
import { inviteStore } from '../../contexts/household/infrastructure/invite-store.ts';
import {
  accountAttached,
  authKeyMatches,
  sessionConditions,
} from '../../contexts/identity/infrastructure/account-conditions.ts';
import { addKeyPair, keyPairUsable } from '../../contexts/identity/infrastructure/key-pairs.ts';
import { latestChange, productsIn } from '../../contexts/library/infrastructure/conditions.ts';
import {
  addHouseholdVault,
  addMemberWrap,
  keyVersionOf,
  keyWrapOf,
  putSharedWrap,
  removeMemberWrap,
  vaultExists,
} from '../../contexts/vault/infrastructure/vault-store.ts';
import { readHouseholdSettings } from '../settings.ts';

/** household のポートに実装をつなぐ。identity と vault の表に書く文は、それぞれが組み立てる */
export function householdDependencies(env: Env, now: () => number): HouseholdDependencies {
  const { enabled, weightPerDay } = readHouseholdSettings(env);
  const access = {
    ...sessionConditions,
    accountAttached,
    authKeyMatches,
    keyPairUsable,
    addKeyPair,
    vaultExists,
    keyVersionOf,
    keyWrapOf,
    addHouseholdVault,
    addMemberWrap,
    putSharedWrap,
    removeMemberWrap,
    latestChange,
    productsIn,
  };
  return {
    households: householdStore(env.DB, access, { weightPerDay }),
    invites: inviteStore(env.DB, access, { weightPerDay }),
    enabled,
    now,
  };
}
