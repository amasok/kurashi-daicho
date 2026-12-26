import { and, eq, exists, gt, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { ChallengeStore, SessionStore } from '../application/ports.ts';
import type { Session } from '../application/session.ts';
import { keyChange } from './key-change.ts';
import { accounts, challenges, devices, sessions } from './schema.ts';

export function sessionStore(d1: D1Database): SessionStore {
  const db = drizzle(d1);
  return {
    async find(tokenHash, now) {
      const [row] = await db
        .select({ session: sessions })
        .from(sessions)
        .leftJoin(accounts, eq(accounts.id, sessions.accountId))
        .leftJoin(devices, eq(devices.id, sessions.deviceId))
        .where(
          and(
            eq(sessions.tokenHash, tokenHash),
            gt(sessions.expiresAt, now),
            isNull(accounts.disabledAt),
            isNull(devices.removedAt),
          ),
        );
      return row && toSession(row.session);
    },

    async start(session, previousTokenHash) {
      // 登録の応答だけが D1 から届かなかったときは、同じ行がもうある
      const insert = db.insert(sessions).values(session).onConflictDoNothing();
      if (previousTokenHash === undefined) {
        await insert;
      } else {
        await db.batch([
          insert,
          db.delete(sessions).where(eq(sessions.tokenHash, previousTokenHash)),
        ]);
      }
    },

    async open(session, pending, proof, now) {
      const { accountId } = pending;
      const mayOpen = and(
        eq(sessions.tokenHash, pending.tokenHash),
        eq(sessions.state, 'key-pending'),
        gt(sessions.expiresAt, now),
        eq(accounts.id, accountId),
        isNull(accounts.disabledAt),
        ...(proof.kind === 'auth-key' ? [eq(accounts.authKeyHash, proof.authKeyHash)] : []),
      ) as SQL;
      const device =
        proof.kind === 'device' ? { id: proof.deviceId, publicKey: proof.publicKey } : proof.device;
      const from = sql`FROM ${sessions} JOIN ${accounts} ON ${accounts.id} = ${sessions.accountId}`;
      const usableDevice =
        device &&
        exists(
          db
            .select({ one: sql`1` })
            .from(devices)
            .where(
              and(
                eq(devices.id, device.id),
                eq(devices.accountId, accountId),
                eq(devices.publicKey, device.publicKey),
                isNull(devices.removedAt),
              ),
            ),
        );
      const openSession = db
        .insert(sessions)
        .select(
          sql`SELECT ${session.tokenHash}, ${session.id}, ${session.state}, ${accountId}, NULL, ${session.deviceId}, ${session.expiresAt}, ${sessions.passkeyId} ${from} WHERE ${and(mayOpen, usableDevice ?? undefined)}`,
        )
        .returning({ id: sessions.id });
      // 開いたときだけ、鍵待ちのセッションを消す
      const opened = sql`EXISTS (SELECT 1 FROM sessions AS opened WHERE opened.token_hash = ${session.tokenHash})`;
      const endPending = db
        .delete(sessions)
        .where(and(eq(sessions.tokenHash, pending.tokenHash), opened));

      if (proof.kind === 'auth-key' && proof.device) {
        const { id, publicKey, label } = proof.device;
        const [, rows] = await db.batch([
          // 同じ端末の登録の送り直しは受け付ける。ほかの端末の行は変えない
          db
            .insert(devices)
            .select(
              sql`SELECT ${id}, ${accountId}, ${publicKey}, ${label}, ${now}, ${now}, NULL ${from} WHERE ${mayOpen}`,
            )
            .onConflictDoNothing({ target: devices.id }),
          openSession,
          endPending,
        ]);
        return rows.length === 1;
      }
      const [rows] = await db.batch([
        openSession,
        endPending,
        db
          .update(devices)
          .set({ lastUsedAt: now })
          .where(and(eq(devices.id, session.deviceId ?? ''), opened)),
      ]);
      return rows.length === 1;
    },

    async end(tokenHash) {
      await db
        .delete(sessions)
        .where(
          or(
            eq(sessions.tokenHash, tokenHash),
            sql`${sessions.deviceId} = (SELECT device_id FROM sessions AS ended WHERE ended.token_hash = ${tokenHash})`,
          ),
        );
    },

    async endOthers(change) {
      const { accountId, tokenHash } = change.session;
      const { record, recorded } = keyChange(db, change);
      const [noticed] = await db.batch([
        record,
        db
          .delete(sessions)
          .where(
            and(eq(sessions.accountId, accountId), ne(sessions.tokenHash, tokenHash), recorded),
          ),
      ]);
      return noticed.length === 1;
    },
  };
}

export function challengeStore(d1: D1Database): ChallengeStore {
  const db = drizzle(d1);
  return {
    async add(value, use, expiresAt) {
      const sessionId = 'sessionId' in use ? use.sessionId : null;
      await db.insert(challenges).values({ value, purpose: use.purpose, sessionId, expiresAt });
    },

    async consume(value, use, now) {
      const consumed = await db
        .delete(challenges)
        .where(
          and(
            eq(challenges.value, value),
            eq(challenges.purpose, use.purpose),
            'sessionId' in use
              ? eq(challenges.sessionId, use.sessionId)
              : isNull(challenges.sessionId),
            gt(challenges.expiresAt, now),
          ),
        )
        .returning({ value: challenges.value });
      return consumed.length === 1;
    },
  };
}

function toSession(row: typeof sessions.$inferSelect): Session | undefined {
  const { id, tokenHash, expiresAt, accountId, emailHmac, deviceId } = row;
  const base = { id, tokenHash, expiresAt };
  if (row.state === 'registration') {
    return emailHmac === null ? undefined : { ...base, state: row.state, emailHmac };
  }
  if (accountId === null) return undefined;
  return row.state === 'open'
    ? { ...base, state: row.state, accountId, deviceId }
    : { ...base, state: row.state, accountId };
}
