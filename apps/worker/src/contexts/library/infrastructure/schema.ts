import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// 列の形だけを写す。制約と索引は migrations/ が決める。

export const products = sqliteTable(
  'products',
  {
    vaultId: text('vault_id').notNull(),
    id: text().notNull(),
    version: integer().notNull(),
    keyVersion: integer('key_version').notNull(),
    createdBy: text('created_by').notNull(),
    change: integer().notNull(),
    changedAt: integer('changed_at').notNull(),
    deletedAt: integer('deleted_at'),
    record: text(),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.id] })],
);

export const productWrites = sqliteTable(
  'product_writes',
  {
    vaultId: text('vault_id').notNull(),
    productId: text('product_id').notNull(),
    id: text().notNull(),
    version: integer().notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.productId, table.id] })],
);

export const storageUsage = sqliteTable('storage_usage', {
  scope: text().primaryKey(),
  recordBytes: integer('record_bytes').notNull(),
});

export const productCounts = sqliteTable('product_counts', {
  vaultId: text('vault_id').primaryKey(),
  products: integer().notNull(),
});

export const productWriteCounts = sqliteTable('product_write_counts', {
  day: text().primaryKey(),
  writes: integer().notNull(),
});
