import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { NOTICE_KINDS } from '../application/ports.ts';

// 列の形だけを写す。制約と索引は migrations/ が決める。

export const accounts = sqliteTable('accounts', {
  id: text().primaryKey(),
  emailHmac: text('email_hmac').notNull(),
  emailCiphertext: text('email_ciphertext').notNull(),
  emailKeyVersion: integer('email_key_version').notNull(),
  authKeyHash: text('auth_key_hash').notNull(),
  registrationId: text('registration_id').notNull(),
  createdAt: integer('created_at').notNull(),
  disabledAt: integer('disabled_at'),
  detachedAt: integer('detached_at'),
  detachedBy: text('detached_by', { enum: ['reset', 'restore', 'withdrawal'] }),
  counterpartId: text('counterpart_id'),
});

export const allowedPeople = sqliteTable('allowed_people', {
  id: text().primaryKey(),
  emailHmac: text('email_hmac').notNull(),
  emailCiphertext: text('email_ciphertext').notNull(),
  emailKeyVersion: integer('email_key_version').notNull(),
  addedAt: integer('added_at').notNull(),
});

export const resets = sqliteTable('resets', {
  accountId: text('account_id').primaryKey(),
  requestedAt: integer('requested_at').notNull(),
  notifiedAt: integer('notified_at'),
  cancelledAt: integer('cancelled_at'),
  blockedUntil: integer('blocked_until'),
});

export const accountKeyPairs = sqliteTable('account_key_pairs', {
  accountId: text('account_id').primaryKey(),
  publicKey: text('public_key').notNull(),
  wrap: text().notNull(),
  createdAt: integer('created_at').notNull(),
});

export const recoveryKeys = sqliteTable(
  'recovery_keys',
  {
    accountId: text('account_id').notNull(),
    version: integer().notNull(),
    wrap: text(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.version] })],
);

export const devices = sqliteTable('devices', {
  id: text().primaryKey(),
  accountId: text('account_id').notNull(),
  publicKey: text('public_key').notNull(),
  label: text().notNull(),
  createdAt: integer('created_at').notNull(),
  lastUsedAt: integer('last_used_at').notNull(),
  removedAt: integer('removed_at'),
});

export const sessions = sqliteTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  id: text().notNull(),
  state: text({ enum: ['registration', 'key-pending', 'open'] }).notNull(),
  accountId: text('account_id'),
  emailHmac: text('email_hmac'),
  deviceId: text('device_id'),
  expiresAt: integer('expires_at').notNull(),
  passkeyId: text('passkey_id'),
  emailVerifiedAt: integer('email_verified_at'),
});

export const emailCodes = sqliteTable('email_codes', {
  cookieHash: text('cookie_hash').primaryKey(),
  requestId: text('request_id').notNull(),
  emailHmac: text('email_hmac').notNull(),
  codeHmac: text('code_hmac').notNull(),
  sent: integer({ mode: 'boolean' }).notNull(),
  failures: integer().notNull().default(0),
  used: integer({ mode: 'boolean' }).notNull().default(false),
  expiresAt: integer('expires_at').notNull(),
});

export const emailSends = sqliteTable(
  'email_sends',
  {
    scope: text().notNull(),
    period: text().notNull(),
    sent: integer().notNull().default(0),
    failures: integer().notNull().default(0),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.scope, table.period] })],
);

export const challenges = sqliteTable('challenges', {
  value: text().primaryKey(),
  purpose: text({
    enum: ['unlock', 'device-status', 'passkey-registration', 'passkey-login'],
  }).notNull(),
  sessionId: text('session_id'),
  expiresAt: integer('expires_at').notNull(),
});

export const passkeys = sqliteTable('passkeys', {
  id: text().primaryKey(),
  accountId: text('account_id').notNull(),
  publicKey: text('public_key').notNull(),
  signCount: integer('sign_count').notNull(),
  label: text().notNull(),
  wrap: text(),
  createdAt: integer('created_at').notNull(),
});

export const waitlist = sqliteTable('waitlist', {
  id: text().primaryKey(),
  emailHmac: text('email_hmac').notNull(),
  emailCiphertext: text('email_ciphertext').notNull(),
  emailKeyVersion: integer('email_key_version').notNull(),
  requestedAt: integer('requested_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
});

export const notices = sqliteTable('notices', {
  id: text().primaryKey(),
  accountId: text('account_id').notNull(),
  kind: text({ enum: NOTICE_KINDS }).notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  emailCiphertext: text('email_ciphertext'),
  emailKeyVersion: integer('email_key_version'),
});
