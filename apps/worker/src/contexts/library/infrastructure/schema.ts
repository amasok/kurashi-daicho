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

export const productMoves = sqliteTable(
  'product_moves',
  {
    vaultId: text('vault_id').notNull(),
    productId: text('product_id').notNull(),
    toVaultId: text('to_vault_id').notNull(),
    toProductId: text('to_product_id').notNull(),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.productId] })],
);

export const storageUsage = sqliteTable('storage_usage', {
  scope: text().primaryKey(),
  recordBytes: integer('record_bytes').notNull(),
  fileBytes: integer('file_bytes').notNull(),
  files: integer().notNull(),
});

export const productCounts = sqliteTable('product_counts', {
  vaultId: text('vault_id').primaryKey(),
  products: integer().notNull(),
});

export const productWriteCounts = sqliteTable('product_write_counts', {
  day: text().primaryKey(),
  writes: integer().notNull(),
});

export const manualFetches = sqliteTable('manual_fetches', {
  day: text().primaryKey(),
  fetches: integer().notNull(),
});

export const files = sqliteTable('files', {
  id: text().primaryKey(),
  vaultId: text('vault_id'),
  createdBy: text('created_by'),
  productId: text('product_id'),
  registrationId: text('registration_id'),
  bytes: integer().notNull(),
  chunks: integer().notNull(),
  state: text({ enum: ['uploading', 'attached', 'detached', 'deleting'] }).notNull(),
  createdAt: integer('created_at').notNull(),
  deleteAt: integer('delete_at'),
});

export const fileChunks = sqliteTable(
  'file_chunks',
  {
    fileId: text('file_id').notNull(),
    number: integer().notNull(),
    permitId: text('permit_id'),
    permittedAt: integer('permitted_at').notNull(),
    arrived: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.fileId, table.number] })],
);

export const r2Operations = sqliteTable(
  'r2_operations',
  {
    day: text().notNull(),
    kind: text({ enum: ['write', 'read'] }).notNull(),
    operations: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.day, table.kind] })],
);

export const r2Audit = sqliteTable('r2_audit', {
  id: integer().primaryKey(),
  position: text().notNull(),
  finishedAt: integer('finished_at'),
});
