import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// 列の形だけを写す。制約と索引は migrations/ が決める。

export const reminderDays = sqliteTable('reminder_days', {
  vaultId: text('vault_id').primaryKey(),
  generation: integer().notNull(),
  change: integer().notNull(),
  days: text().notNull(),
  writtenOn: text('written_on').notNull(),
  writes: integer().notNull(),
});

export const pushSubscriptions = sqliteTable('push_subscriptions', {
  deviceId: text('device_id').primaryKey(),
  endpoint: text().notNull(),
  endpointKeyVersion: integer('endpoint_key_version').notNull(),
  muted: text().notNull(),
  lastSentOn: text('last_sent_on').notNull(),
  lastTriedAt: integer('last_tried_at'),
  failures: integer().notNull(),
  createdAt: integer('created_at').notNull(),
  signals: integer().notNull(),
  signaledAt: integer('signaled_at'),
});

export const reminderSignals = sqliteTable(
  'reminder_signals',
  {
    vaultId: text('vault_id').notNull(),
    recordId: text('record_id').notNull(),
    schedule: text().notNull(),
    doneThrough: integer('done_through'),
    roundAt: integer('round_at'),
    sent: integer().notNull(),
    nextAt: integer('next_at'),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.recordId] })],
);

export const signalCounts = sqliteTable('signal_counts', {
  day: text().primaryKey(),
  writes: integer().notNull(),
  dones: integer().notNull(),
  sends: integer().notNull(),
  operationId: text('operation_id').notNull(),
});

export const pushSignatures = sqliteTable('push_signatures', {
  origin: text().primaryKey(),
  publicKey: text('public_key').notNull(),
  authorization: text().notNull(),
  usableUntil: integer('usable_until').notNull(),
});

export const reminderCounts = sqliteTable('reminder_counts', {
  day: text().primaryKey(),
  daysWrites: integer('days_writes').notNull(),
  subscriptionWrites: integer('subscription_writes').notNull(),
  operationId: text('operation_id').notNull(),
});
