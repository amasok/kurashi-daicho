import { FIRST_VAULT_KEY_VERSION } from '@torisetsu/domain/vault';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { NewPersonalVault, VaultStore } from '../application/ports.ts';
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
        .where(and(eq(vaultKeyWraps.holderKind, 'account'), eq(vaultKeyWraps.holderId, accountId))),
  };
}

/**
 * ほかのコンテキストの文に入れる、アカウントが保管庫を開ける条件。app/ が渡す
 * @param keyVersion 渡せば、保管庫のいまの鍵の版と同じことも確かめる
 */
export function vaultOpenable(accountId: string, vaultId: string | SQL, keyVersion?: number): SQL {
  const current = keyVersion === undefined ? sql`` : sql` AND ${vaults.keyVersion} = ${keyVersion}`;
  return sql`EXISTS (SELECT 1 FROM ${vaultKeyWraps} JOIN ${vaults} ON ${vaults.id} = ${vaultKeyWraps.vaultId} AND ${vaults.keyVersion} = ${vaultKeyWraps.keyVersion} WHERE ${vaultKeyWraps.holderKind} = 'account' AND ${vaultKeyWraps.holderId} = ${accountId} AND ${vaults.id} = ${vaultId}${current})`;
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
