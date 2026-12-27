import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// 列の形だけを写す。制約と索引は migrations/ が決める。

export const vaults = sqliteTable('vaults', {
  id: text().primaryKey(),
  kind: text({ enum: ['personal', 'household'] }).notNull(),
  keyVersion: integer('key_version').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const vaultKeyWraps = sqliteTable(
  'vault_key_wraps',
  {
    /** `household-key` は、`keyVersion` の鍵で暗号化した 1 つ前の版の鍵。`holderId` は保管庫の ID */
    holderKind: text('holder_kind', {
      enum: ['account', 'agent', 'member', 'shared', 'household-key'],
    }).notNull(),
    holderId: text('holder_id').notNull(),
    vaultId: text('vault_id').notNull(),
    keyVersion: integer('key_version').notNull(),
    wrap: text().notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.holderKind, table.holderId, table.vaultId, table.keyVersion] }),
  ],
);
