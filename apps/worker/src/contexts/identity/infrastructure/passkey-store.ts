import { MAX_PASSKEYS } from '@torisetsu/domain/identity';
import { and, asc, eq, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { PasskeyStore } from '../application/ports.ts';
import { usable } from './account-conditions.ts';
import { keyChange } from './key-change.ts';
import { accounts, passkeys, sessions } from './schema.ts';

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

    async add({ id, publicKey, signCount, label, wrap }, change) {
      const { accountId } = change.session;
      const { record, recorded } = keyChange(
        db,
        change,
        sql`NOT EXISTS (SELECT 1 FROM passkeys AS known WHERE known.id = ${id}) AND (SELECT count(*) FROM passkeys AS own WHERE own.account_id = ${accountId}) < ${MAX_PASSKEYS}`,
      );
      const [noticed] = await db.batch([
        record,
        db
          .insert(passkeys)
          .select(
            sql`SELECT ${id}, ${accountId}, ${publicKey}, ${signCount}, ${label}, ${wrap}, ${change.now} WHERE ${recorded}`,
          ),
      ]);
      return noticed.length === 1;
    },

    async remove(id, change) {
      const { accountId } = change.session;
      const { record, recorded } = keyChange(
        db,
        change,
        sql`EXISTS (SELECT 1 FROM passkeys AS own WHERE own.id = ${id} AND own.account_id = ${accountId})`,
      );
      const [noticed] = await db.batch([
        record,
        // それで始めたセッションは、外部キーの決まりで一緒に消える
        db
          .delete(passkeys)
          .where(and(eq(passkeys.id, id), eq(passkeys.accountId, accountId), recorded)),
      ]);
      return noticed.length === 1;
    },

    async logIn(session, passkey, newSignCount, previousTokenHash, now) {
      const started = sql`EXISTS (SELECT 1 FROM sessions AS started WHERE started.token_hash = ${session.tokenHash})`;
      const [rows] = await db.batch([
        db
          .insert(sessions)
          .select(
            sql`SELECT ${session.tokenHash}, ${session.id}, ${session.state}, ${session.accountId}, NULL, NULL, ${session.expiresAt}, ${passkeys.id}, NULL FROM ${passkeys} JOIN ${accounts} ON ${accounts.id} = ${passkeys.accountId} WHERE ${and(
              eq(passkeys.id, passkey.id),
              eq(passkeys.accountId, session.accountId),
              eq(passkeys.publicKey, passkey.publicKey),
              usable(now),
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
