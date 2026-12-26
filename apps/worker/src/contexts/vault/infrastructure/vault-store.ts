import { FIRST_VAULT_KEY_VERSION } from '@torisetsu/domain/vault';
import { and, eq } from 'drizzle-orm';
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
