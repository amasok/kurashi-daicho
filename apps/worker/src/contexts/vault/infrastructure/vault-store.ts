import { FIRST_VAULT_KEY_VERSION } from '@torisetsu/domain/vault';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { AgentKeyWrap, NewPersonalVault, VaultStore } from '../application/ports.ts';
import { vaultKeyWraps, vaults } from './schema.ts';

export function vaultStore(d1: D1Database): VaultStore {
  const db = drizzle(d1);
  return {
    listKeyWraps: (accountId) =>
      db
        .select({
          id: vaults.id,
          kind: vaults.kind,
          keyVersion: vaults.keyVersion,
          keyWrap: vaultKeyWraps.wrap,
        })
        .from(vaultKeyWraps)
        .innerJoin(
          vaults,
          and(
            eq(vaults.id, vaultKeyWraps.vaultId),
            eq(vaults.keyVersion, vaultKeyWraps.keyVersion),
          ),
        )
        .where(
          and(
            eq(vaultKeyWraps.holderKind, 'account'),
            eq(vaultKeyWraps.holderId, accountId),
            // 1 つ前の画面は、知らない種類が混じると、応答ごと断る
            eq(vaults.kind, 'personal'),
          ),
        ),
  };
}

/**
 * ほかのコンテキストの文に入れる、アカウントが保管庫を開ける条件。app/ が渡す
 * @param keyVersion 渡せば、保管庫のいまの鍵の版と同じことも確かめる
 */
export function vaultOpenable(
  accountId: string | SQL,
  vaultId: string | SQL,
  keyVersion?: number | SQL,
): SQL {
  const current = keyVersion === undefined ? sql`` : sql` AND ${vaults.keyVersion} = ${keyVersion}`;
  return sql`EXISTS (SELECT 1 FROM ${vaultKeyWraps} JOIN ${vaults} ON ${vaults.id} = ${vaultKeyWraps.vaultId} AND ${vaults.keyVersion} = ${vaultKeyWraps.keyVersion} WHERE ${vaultKeyWraps.holderKind} = 'account' AND ${vaultKeyWraps.holderId} = ${accountId} AND ${vaults.id} = ${vaultId}${current})`;
}

/** 自分だけの保管庫に限る。家族の保管庫を指していれば、開けないものと同じに断る */
export function personalVaultOpenable(
  accountId: string | SQL,
  vaultId: string | SQL,
  keyVersion?: number | SQL,
): SQL {
  const personal = sql`EXISTS (SELECT 1 FROM ${vaults} WHERE ${vaults.id} = ${vaultId} AND ${vaults.kind} = 'personal')`;
  return sql`(${personal} AND ${vaultOpenable(accountId, vaultId, keyVersion)})`;
}

/** 登録で vault の表に書く文。identity の文と 1 つの batch で流す (docs/architecture.md) */
export function personalVaultStatements(
  d1: D1Database,
  { id, keyWrap, ownerId, createdAt }: NewPersonalVault,
): BatchItem<'sqlite'>[] {
  const db = drizzle(d1);
  const keyVersion = FIRST_VAULT_KEY_VERSION;
  return [
    db.insert(vaults).values({ id, kind: 'personal', keyVersion, createdAt }),
    db.insert(vaultKeyWraps).values({
      holderKind: 'account',
      holderId: ownerId,
      vaultId: id,
      keyVersion,
      wrap: keyWrap,
      createdAt,
    }),
  ];
}

/**
 * 消えるアカウントの、自分だけの保管庫を消す文。鍵の包みも一緒に消える。
 * @param accountIds アカウントの ID を選ぶ問い合わせ。identity が組み立てる
 */
export function deletePersonalVaults(d1: D1Database, accountIds: SQL): BatchItem<'sqlite'> {
  return drizzle(d1)
    .delete(vaults)
    .where(
      sql`${vaults.kind} = 'personal' AND ${vaults.id} IN (SELECT held.vault_id FROM vault_key_wraps AS held WHERE held.holder_kind = 'account' AND held.holder_id IN (${accountIds}))`,
    );
}

/**
 * エージェントのトークンで包んだ鍵を置く文。agent の文と 1 つの batch で流す
 * @param when 同じ batch で、トークンが書けたか
 */
export function addAgentWrap(d1: D1Database, held: AgentKeyWrap, when: SQL): BatchItem<'sqlite'> {
  const { tokenId, vaultId, keyVersion, keyWrap, createdAt } = held;
  return drizzle(d1)
    .insert(vaultKeyWraps)
    .select(
      sql`SELECT 'agent', ${tokenId}, ${vaultId}, ${keyVersion}, ${keyWrap}, ${createdAt} WHERE ${when}`,
    );
}

/** 同じ包みが、もう置いてあるか */
export function agentWrapHeld({ tokenId, vaultId, keyVersion, keyWrap }: AgentKeyWrap): SQL {
  return sql`EXISTS (SELECT 1 FROM ${vaultKeyWraps} WHERE ${vaultKeyWraps.holderKind} = 'agent' AND ${vaultKeyWraps.holderId} = ${tokenId} AND ${vaultKeyWraps.vaultId} = ${vaultId} AND ${vaultKeyWraps.keyVersion} = ${keyVersion} AND ${vaultKeyWraps.wrap} = ${keyWrap})`;
}

/** ほかのコンテキストの文に入れる、トークンで包んだ鍵を選ぶ式。なければ NULL */
export function agentWrapOf(tokenId: SQL, vaultId: SQL, keyVersion: SQL): SQL<string | null> {
  return sql`(SELECT ${vaultKeyWraps.wrap} FROM ${vaultKeyWraps} WHERE ${vaultKeyWraps.holderKind} = 'agent' AND ${vaultKeyWraps.holderId} = ${tokenId} AND ${vaultKeyWraps.vaultId} = ${vaultId} AND ${vaultKeyWraps.keyVersion} = ${keyVersion})`;
}

/** @param tokenIds トークンの ID を選ぶ問い合わせ。agent が組み立てる */
export function removeAgentWraps(d1: D1Database, tokenIds: SQL): BatchItem<'sqlite'> {
  return drizzle(d1)
    .delete(vaultKeyWraps)
    .where(
      sql`${vaultKeyWraps.holderKind} = 'agent' AND ${vaultKeyWraps.holderId} IN (${tokenIds})`,
    );
}
