import { and, asc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { PasskeyStore } from '../application/ports.ts';
import { accounts, devices, notices, passkeys, sessions } from './schema.ts';

export function passkeyStore(d1: D1Database): PasskeyStore {
  const db = drizzle(d1);
  return {
    list: (accountId) =>
      db
        .select({
          id: passkeys.id,
          label: passkeys.label,
          wrap: passkeys.wrap,
          createdAt: passkeys.createdAt,
        })
        .from(passkeys)
        .where(eq(passkeys.accountId, accountId))
        .orderBy(asc(passkeys.createdAt), asc(passkeys.id)),

    async find(id) {
      const [passkey] = await db
        .select({
          accountId: passkeys.accountId,
          publicKey: passkeys.publicKey,
          signCount: passkeys.signCount,
        })
        .from(passkeys)
        .where(eq(passkeys.id, id));
      return passkey;
    },

    async add({ id, publicKey, signCount, label, wrap }, session, authKeyHash, notice, now) {
      const { accountId } = session;
      const [added] = await db.batch([
        db
          .insert(passkeys)
          .select(
            sql`SELECT ${id}, ${accountId}, ${publicKey}, ${signCount}, ${label}, ${wrap}, ${now} FROM ${sessions} JOIN ${accounts} ON ${accounts.id} = ${sessions.accountId} LEFT JOIN ${devices} ON ${devices.id} = ${sessions.deviceId} WHERE ${and(
              eq(sessions.tokenHash, session.tokenHash),
              eq(sessions.state, 'open'),
              gt(sessions.expiresAt, now),
              eq(accounts.id, accountId),
              isNull(accounts.disabledAt),
              eq(accounts.authKeyHash, authKeyHash),
              isNull(devices.removedAt),
            )}`,
          )
          .onConflictDoNothing()
          .returning({ id: passkeys.id }),
        // 足せたときだけ、知らせを残す
        db
          .insert(notices)
          .select(
            sql`SELECT ${notice.id}, ${accountId}, ${notice.kind}, ${notice.createdAt}, ${notice.expiresAt} FROM ${passkeys} WHERE ${and(
              eq(passkeys.id, id),
              eq(passkeys.accountId, accountId),
              eq(passkeys.createdAt, now),
            )}`,
          ),
      ]);
      return added.length === 1;
    },

    async logIn(session, passkey, newSignCount, previousTokenHash) {
      const started = sql`EXISTS (SELECT 1 FROM sessions AS started WHERE started.token_hash = ${session.tokenHash})`;
      const [rows] = await db.batch([
        db
          .insert(sessions)
          .select(
            sql`SELECT ${session.tokenHash}, ${session.id}, ${session.state}, ${session.accountId}, NULL, NULL, ${session.expiresAt}, ${passkeys.id} FROM ${passkeys} JOIN ${accounts} ON ${accounts.id} = ${passkeys.accountId} WHERE ${and(
              eq(passkeys.id, passkey.id),
              eq(passkeys.accountId, session.accountId),
              eq(passkeys.publicKey, passkey.publicKey),
              isNull(accounts.disabledAt),
              // 同じ回数の応答が並行して届いても、1 つだけを通す
              or(
                sql`${passkeys.signCount} < ${newSignCount}`,
                and(eq(passkeys.signCount, 0), sql`${newSignCount} = 0`),
              ),
            )}`,
          )
          .returning({ id: sessions.id }),
        db
          .update(passkeys)
          .set({ signCount: newSignCount })
          .where(and(eq(passkeys.id, passkey.id), started)),
        db.delete(sessions).where(and(eq(sessions.tokenHash, previousTokenHash ?? ''), started)),
      ]);
      return rows.length === 1;
    },
  };
}
