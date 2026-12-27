import { MAX_JOINED_HOUSEHOLDS } from '@torisetsu/domain/household';
import type { HouseholdDependencies } from '../../contexts/household/application/ports.ts';
import type { HouseholdSettings } from '../../contexts/household/infrastructure/conditions.ts';
import { householdStore } from '../../contexts/household/infrastructure/household-store.ts';
import { inviteStore } from '../../contexts/household/infrastructure/invite-store.ts';
import { singleHouseholdReader } from '../../contexts/household/infrastructure/single-household.ts';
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
  putPersonalWrap,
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
    putPersonalWrap,
    removeMemberWrap,
    latestChange,
    productsIn,
  };
  const connect = (settings: Omit<HouseholdSettings, 'weightPerDay'>) => ({
    households: householdStore(env.DB, access, { ...settings, weightPerDay }),
    invites: inviteStore(env.DB, access, { ...settings, weightPerDay }),
  });
  return {
    ...connect({ maxJoined: MAX_JOINED_HOUSEHOLDS, ownWrap: 'shared' }),
    // 1 つ前の画面は、1 人 1 つまでで、包みは `account` に置く
    single: {
      ...connect({ maxJoined: 1, ownWrap: 'account' }),
      reader: singleHouseholdReader(env.DB, access),
    },
    enabled,
    now,
  };
}
