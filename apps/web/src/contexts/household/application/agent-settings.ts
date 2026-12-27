import type { AccountKey, VaultKey } from '@torisetsu/crypto';
import type { AgentVaultSetting } from '@torisetsu/domain/agent';
import type { HouseholdKeys, OpenedVault } from '../../vault/index.ts';
import { openOwnKeys, openWithOwnKeys } from './keys.ts';
import { newEvent, openName } from './names.ts';
import {
  type HouseholdApi,
  HouseholdError,
  type KeyedEvent,
  type StoredHousehold,
} from './ports.ts';

// 共有の保管庫を、エージェントに使わせるか (docs/stage-5.md の「エージェント」)

/** 変えるもの。保管庫のことか、1 人のことか */
export type AgentTarget = { readonly setting: AgentVaultSetting } | { readonly member: string };

/** 全員に残す知らせ */
export async function agentEvent(
  { found, vault }: { readonly found: StoredHousehold; readonly vault: OpenedVault },
  target: AgentTarget,
  allowed: boolean,
): Promise<KeyedEvent> {
  if ('setting' in target) return newEvent(vault, { setting: target.setting, allowed });
  const member = found.members.find(({ accountId }) => accountId === target.member);
  if (!member) throw new HouseholdError('household-changed');
  const name = await openName(vault, 'household-member', member.accountId, member.name);
  return newEvent(vault, { name: name ?? '', allowed });
}

/** エージェントに渡す、共有の保管庫のいまの鍵。使い終わったら、受け取った側が `key` を消す */
export interface LentKey {
  readonly id: string;
  readonly keyVersion: number;
  readonly key: VaultKey;
}

/** 選んだ保管庫の鍵を、いま届いているものから開く。1 つでも開けなければ、どれも渡さない */
export async function lendKeys(
  api: HouseholdApi,
  accountId: string,
  accountKey: AccountKey,
  before: readonly HouseholdKeys[],
  ids: readonly string[],
): Promise<readonly LentKey[]> {
  if (ids.length === 0) return [];
  const { households } = await api.list();
  const own = await openOwnKeys(api, accountId, accountKey);
  const lent: LentKey[] = [];
  try {
    for (const id of ids) {
      const found = households.find((household) => household.id === id);
      if (!found) throw new HouseholdError('not-found');
      // オーナーが人を確かめ直すまで、鍵を渡さない
      if (found.needsCheck) throw new HouseholdError('vault-key-changed');
      const held = before.find((keys) => keys.id === id);
      const { vaultKey } = await openWithOwnKeys(own, found, held);
      lent.push({ id, keyVersion: found.keyVersion, key: vaultKey });
    }
    return lent;
  } catch (error) {
    for (const { key } of lent) key.fill(0);
    throw error;
  }
}
