import { END_REASONS, HOUSEHOLD_EVENT_KINDS, MEMBER_ROLES } from '@torisetsu/domain/household';
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// 列の形だけを写す。制約と索引は migrations/ が決める。

export const households = sqliteTable('households', {
  vaultId: text('vault_id').primaryKey(),
  managerId: text('manager_id'),
  term: integer().notNull(),
  name: text().notNull(),
  nameKeyVersion: integer('name_key_version').notNull(),
  nameVersion: integer('name_version').notNull(),
  createdAt: integer('created_at').notNull(),
  rotationDue: integer('rotation_due', { mode: 'boolean' }).notNull(),
  checkDue: integer('check_due', { mode: 'boolean' }).notNull(),
  versionFloor: integer('version_floor').notNull(),
  endedAt: integer('ended_at'),
  roster: text(),
  rosterVersion: integer('roster_version').notNull(),
  handoverId: text('handover_id'),
  handoverTo: text('handover_to'),
  handoverExpiresAt: integer('handover_expires_at'),
  handoverAcceptedAt: integer('handover_accepted_at'),
  /** あとを頼む人 */
  successorId: text('successor_id'),
  takeoverId: text('takeover_id'),
  takeoverAt: integer('takeover_at'),
  takeoverReadyAt: integer('takeover_ready_at'),
});

export const householdMembers = sqliteTable(
  'household_members',
  {
    vaultId: text('vault_id').notNull(),
    accountId: text('account_id').notNull(),
    name: text().notNull(),
    nameKeyVersion: integer('name_key_version').notNull(),
    nameVersion: integer('name_version').notNull(),
    notes: text().notNull(),
    notesVersion: integer('notes_version').notNull(),
    notesTerm: integer('notes_term').notNull(),
    joinedAt: integer('joined_at').notNull(),
    endedAt: integer('ended_at'),
    role: text({ enum: MEMBER_ROLES }).notNull(),
    endedBy: text('ended_by', { enum: END_REASONS }),
    /** その人のエージェントに使わせるか。オーナーの行では見ない */
    agentAllowed: integer('agent_allowed', { mode: 'boolean' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.accountId] })],
);

export const householdInvites = sqliteTable(
  'household_invites',
  {
    vaultId: text('vault_id').notNull(),
    id: text().notNull(),
    keyVersion: integer('key_version').notNull(),
    lookup: text().notNull(),
    content: text().notNull(),
    secret: text().notNull(),
    expiresAt: integer('expires_at').notNull(),
    requestedBy: text('requested_by'),
    requestedAt: integer('requested_at'),
    request: text(),
    notes: text(),
    notesVersion: integer('notes_version'),
    role: text({ enum: MEMBER_ROLES }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.id] })],
);

/** 招待に使った「探すための値」。消さない */
export const householdInviteLookups = sqliteTable('household_invite_lookups', {
  lookup: text().primaryKey(),
});

/** 名前の招待。1 つの保管庫で、1 人に 1 つまで */
export const householdDirectInvites = sqliteTable(
  'household_direct_invites',
  {
    vaultId: text('vault_id').notNull(),
    accountId: text('account_id').notNull(),
    id: text().notNull(),
    role: text({ enum: MEMBER_ROLES }).notNull(),
    term: integer().notNull(),
    keyVersion: integer('key_version').notNull(),
    content: text().notNull(),
    keyWrap: text('key_wrap').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.accountId] })],
);

/** 新しいオーナーを伝える伝言 */
export const householdHandovers = sqliteTable(
  'household_handovers',
  {
    vaultId: text('vault_id').notNull(),
    accountId: text('account_id').notNull(),
    term: integer().notNull(),
    requestId: text('request_id').notNull(),
    managerId: text('manager_id').notNull(),
    keyVersion: integer('key_version').notNull(),
    content: text().notNull(),
    /** 引き継いだときだけ */
    roster: text(),
    keyWrap: text('key_wrap'),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.accountId, table.term] })],
);

/** 相手の控え */
export const accountContacts = sqliteTable('account_contacts', {
  accountId: text('account_id').primaryKey(),
  content: text().notNull(),
  version: integer().notNull(),
});

export const householdEvents = sqliteTable(
  'household_events',
  {
    vaultId: text('vault_id').notNull(),
    createdAt: integer('created_at').notNull(),
    id: text().notNull(),
    kind: text({ enum: HOUSEHOLD_EVENT_KINDS }).notNull(),
    accountId: text('account_id').notNull(),
    keyVersion: integer('key_version').notNull(),
    content: text().notNull(),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.createdAt, table.id] })],
);

export const householdCounts = sqliteTable('household_counts', {
  day: text().primaryKey(),
  weight: integer().notNull(),
  operationId: text('operation_id').notNull(),
  agentWrites: integer('agent_writes').notNull(),
});
