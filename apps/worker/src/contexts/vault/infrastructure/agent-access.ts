import type { AgentVaultSetting } from '@torisetsu/domain/agent';
import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import { vaultKeyWraps, vaults } from './schema.ts';

// エージェントに使わせるかの設定 (docs/stage-5.md の「エージェント」)。
// `agent_access` の NULL は、種類ごとのはじめの値 (自分だけは許す、共有は許さない) と読む

/** 保管庫の行の、設定の値 (0 か 1) を選ぶ式 */
const settingIn = (vault: 'opened' | 'configured', setting: AgentVaultSetting): SQL =>
  // 名前はコードの中の決まった文字だけ
  sql.raw(
    setting === 'people'
      ? `${vault}.agent_people`
      : `coalesce(${vault}.agent_access, ${vault}.kind = 'personal')`,
  );

/** ほかのコンテキストの文に入れる、保管庫の設定。保管庫がなければ NULL */
export const agentSettingOf = (setting: AgentVaultSetting, vaultId: SQL): SQL<number> =>
  sql`(SELECT ${settingIn('configured', setting)} FROM vaults AS configured WHERE configured.id = ${vaultId})`;

/** 設定を変える文 */
export const setAgentSetting = (
  d1: D1Database,
  setting: AgentVaultSetting,
  { vaultId, allowed }: { readonly vaultId: SQL; readonly allowed: boolean },
  when: SQL,
): BatchItem<'sqlite'> =>
  drizzle(d1)
    .update(vaults)
    .set(setting === 'people' ? { agentPeople: allowed } : { agentAccess: allowed })
    .where(sql`${vaults.id} = ${vaultId} AND ${when}`);

interface AgentVault {
  readonly tokenId: SQL;
  readonly accountId: SQL;
  readonly vaultId: SQL;
  readonly keyVersion: SQL;
}

/**
 * エージェントが、いまその保管庫を使えるかの条件。保管庫で許していて、`keyVersion` がいまの版で、
 * その版のトークンの包みがあること。自分だけの保管庫は本人の包みがあること、共有の保管庫は
 * `inHousehold` を満たすことも要る
 * @param inHousehold その人のエージェントが、共有の保管庫を使ってよいか。household が組み立て、app/ が渡す
 * @param withPeople 「人」を見せることも許しているか
 */
export const agentVaultOpenable =
  (inHousehold: (accountId: SQL, vaultId: SQL) => SQL) =>
  ({ tokenId, accountId, vaultId, keyVersion }: AgentVault, withPeople = false): SQL =>
    sql`EXISTS (SELECT 1 FROM vaults AS opened WHERE opened.id = ${vaultId} AND opened.key_version = ${keyVersion} AND ${settingIn('opened', 'access')} = 1${withPeople ? sql` AND ${settingIn('opened', 'people')} = 1` : sql``} AND EXISTS (SELECT 1 FROM vault_key_wraps AS carried WHERE carried.holder_kind = 'agent' AND carried.holder_id = ${tokenId} AND carried.vault_id = opened.id AND carried.key_version = opened.key_version) AND CASE opened.kind WHEN 'personal' THEN EXISTS (SELECT 1 FROM vault_key_wraps AS held WHERE held.holder_kind = 'account' AND held.holder_id = ${accountId} AND held.vault_id = opened.id AND held.key_version = opened.key_version) WHEN 'household' THEN ${inHousehold(accountId, sql`opened.id`)} ELSE 0 END)`;

/** トークンに包みのある、共有の保管庫の ID と鍵の版 (`vault_id`・`key_version`) を選ぶ問い合わせ。いまの版だけ */
export const sharedVaultsHeldBy = (tokenId: SQL): SQL =>
  sql`SELECT carried.vault_id, carried.key_version FROM vault_key_wraps AS carried JOIN vaults AS known ON known.id = carried.vault_id AND known.key_version = carried.key_version WHERE carried.holder_kind = 'agent' AND carried.holder_id = ${tokenId} AND known.kind = 'household'`;

/** トークンと一緒に置く、共有の保管庫の包み */
export interface SharedAgentWrap {
  readonly vaultId: string;
  readonly keyVersion: number;
  readonly keyWrap: string;
}

/** 渡す値を 1 つにまとめる。D1 が 1 つの文に渡せる値は 100 個まで */
const listed = (wraps: readonly SharedAgentWrap[]): SQL =>
  sql`json_each(${JSON.stringify(wraps)}) AS chosen`;
const CHOSEN = {
  vaultId: sql`chosen.value ->> 'vaultId'`,
  keyVersion: sql`chosen.value ->> 'keyVersion'`,
  keyWrap: sql`chosen.value ->> 'keyWrap'`,
} as const;

/** 共有の保管庫の包みを置く文。agent の文と 1 つの batch で流す */
export const addSharedAgentWraps = (
  d1: D1Database,
  {
    tokenId,
    wraps,
    createdAt,
  }: {
    readonly tokenId: string;
    readonly wraps: readonly SharedAgentWrap[];
    readonly createdAt: number;
  },
  when: SQL,
): BatchItem<'sqlite'> =>
  drizzle(d1)
    .insert(vaultKeyWraps)
    .select(
      sql`SELECT 'agent', ${tokenId}, ${CHOSEN.vaultId}, ${CHOSEN.keyVersion}, ${CHOSEN.keyWrap}, ${createdAt} FROM ${listed(wraps)} WHERE ${when}`,
    );

/** トークンの共有の保管庫の包みが、渡したものとちょうど同じか */
export const sharedAgentWrapsHeld = (tokenId: string, wraps: readonly SharedAgentWrap[]): SQL =>
  sql`(SELECT count(*) FROM vault_key_wraps AS carried JOIN vaults AS known ON known.id = carried.vault_id WHERE carried.holder_kind = 'agent' AND carried.holder_id = ${tokenId} AND known.kind = 'household') = ${wraps.length} AND NOT EXISTS (SELECT 1 FROM ${listed(wraps)} WHERE NOT EXISTS (SELECT 1 FROM vault_key_wraps AS carried WHERE carried.holder_kind = 'agent' AND carried.holder_id = ${tokenId} AND carried.vault_id = ${CHOSEN.vaultId} AND carried.key_version = ${CHOSEN.keyVersion} AND carried.wrap = ${CHOSEN.keyWrap}))`;

/**
 * 選んだどれもが、その人がいま開ける共有の保管庫か
 * @param memberOf household が組み立て、app/ が渡す
 */
export const sharedVaultsOpenable =
  (memberOf: (accountId: string | SQL, vaultId: SQL) => SQL) =>
  (
    accountId: string,
    wraps: readonly SharedAgentWrap[],
    { current }: { readonly current: boolean },
  ): SQL =>
    sql`NOT EXISTS (SELECT 1 FROM ${listed(wraps)} WHERE NOT EXISTS (SELECT 1 FROM vaults AS opened WHERE opened.id = ${CHOSEN.vaultId} AND opened.kind = 'household'${current ? sql` AND opened.key_version = ${CHOSEN.keyVersion}` : sql``} AND ${memberOf(accountId, sql`opened.id`)}))`;
