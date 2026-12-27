import { and, eq, exists, gt, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import { alias } from 'drizzle-orm/sqlite-core';
import type { ChallengeStore, SessionStore } from '../application/ports.ts';
import type { Session } from '../application/session.ts';
import { notWithdrawn, reachable, usable, writable } from './account-conditions.ts';
import { limitedKeyChange, recordNotice } from './key-change.ts';
import { endOthersCount } from './own-writes.ts';
import { cancelReset, resetPending, verifiedByEmail } from './reset-store.ts';
import { accounts, challenges, devices, resets, sessions } from './schema.ts';

/** @param deviceIds 端末の ID を選ぶ問い合わせ */
export type EndPushes = (deviceIds: SQL, when: SQL) => BatchItem<'sqlite'>;

/** ログアウトのほかに、止めるものがあるかの条件。agent と reminder の表を読むので、app/ が渡す */
export interface Connections {
  readonly agents: (accountId: string, now: number) => SQL;
  readonly pushes: (deviceIds: SQL) => SQL;
}

/**
 * @param endAgents 「ほかをすべてログアウト」と同じ batch で、エージェントを止める文。
 * agent と vault の表に書くので、app/ が渡す
 * @param endPushes ログアウトする端末への通知を止める文。reminder の表に書くので、app/ が渡す
 */
export function sessionStore(
  d1: D1Database,
  endAgents: (accountId: string, now: number, when: SQL) => BatchItem<'sqlite'>[],
  endPushes: EndPushes,
  connections: Connections,
): SessionStore {
  const db = drizzle(d1);
  return {
    async find(tokenHash, now) {
      const [row] = await db
        .select({ session: sessions, resetPending: sql<number | null>`${resetPending(now)}` })
        .from(sessions)
        .leftJoin(accounts, eq(accounts.id, sessions.accountId))
        .leftJoin(devices, eq(devices.id, sessions.deviceId))
        .leftJoin(resets, eq(resets.accountId, sessions.accountId))
        .where(
          and(
            eq(sessions.tokenHash, tokenHash),
            gt(sessions.expiresAt, now),
            // 登録用のセッションには、アカウントがまだない。退会したものは、取り消すための鍵待ちだけができる
            reachable(now),
            or(eq(sessions.state, 'key-pending'), notWithdrawn()),
            isNull(devices.removedAt),
          ),
        );
      const session = row && toSession(row.session);
      // 申し込みの行がなければ、条件は NULL になる
      return session && { session, resetPending: row.resetPending === 1 };
    },

    async selectAccount(session, accountId, now) {
      const own = alias(accounts, 'own');
      const selected = await db
        .update(sessions)
        .set({ accountId })
        .where(
          and(
            verifiedByEmail(session, now),
            sql`EXISTS (SELECT 1 FROM ${accounts} JOIN ${accounts} AS own ON ${own.emailHmac} = ${accounts.emailHmac} WHERE ${and(
              eq(own.id, session.accountId),
              isNull(own.disabledAt),
              eq(accounts.id, accountId),
              reachable(now),
            )})`,
          ),
        )
        .returning({ id: sessions.id });
      return selected.length === 1;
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

    async open(session, pending, proof, { deviceAdded, resetCancelled, withdrawalCancelled }, now) {
      const { accountId } = pending;
      const mayOpen = and(
        eq(sessions.tokenHash, pending.tokenHash),
        eq(sessions.state, 'key-pending'),
        gt(sessions.expiresAt, now),
        eq(accounts.id, accountId),
        usable(now),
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
          sql`SELECT ${session.tokenHash}, ${session.id}, ${session.state}, ${accountId}, NULL, ${session.deviceId}, ${session.expiresAt}, ${sessions.passkeyId}, ${sessions.emailVerifiedAt} ${from} WHERE ${and(mayOpen, usableDevice ?? undefined)}`,
        )
        .returning({ id: sessions.id });
      // 開いたときだけ、鍵待ちのセッションを消す
      const opened = sql`EXISTS (SELECT 1 FROM sessions AS opened WHERE opened.token_hash = ${session.tokenHash})`;
      const endPending = db
        .delete(sessions)
        .where(and(eq(sessions.tokenHash, pending.tokenHash), opened));

      // 鍵を開けた人がいるので、作り直しの申し込みは取り消す
      const cancel = cancelReset(db, resetCancelled, opened);

      // 退会の取り消しを先に書く。続く文からは、ふつうのアカウントに見える
      const restored = recordNotice(
        db,
        withdrawalCancelled,
        sql`${sessions} JOIN ${accounts} ON ${accounts.id} = ${sessions.accountId}`,
        proof.kind === 'auth-key' && proof.cancelWithdrawal
          ? and(
              verifiedByEmail(pending, now),
              gt(sessions.emailVerifiedAt, accounts.detachedAt),
              eq(accounts.detachedBy, 'withdrawal'),
              eq(accounts.authKeyHash, proof.authKeyHash),
              reachable(now),
              // 端末を登録できずに開けないなら、退会も取り消さない
              device
                ? or(
                    usableDevice ?? undefined,
                    sql`NOT EXISTS (SELECT 1 FROM ${devices} WHERE ${devices.id} = ${device.id})`,
                  )
                : undefined,
              // 前のコードに戻していた間に、同じアドレスで登録されていた
              sql`NOT EXISTS (SELECT 1 FROM accounts AS attached WHERE attached.email_hmac = ${accounts.emailHmac} AND attached.detached_at IS NULL)`,
            )
          : sql`0`,
      );
      const cancelWithdrawal = [
        restored.record,
        db
          .update(accounts)
          .set({ detachedAt: null, detachedBy: null })
          .where(and(eq(accounts.id, accountId), restored.recorded)),
      ] as const;

      if (proof.kind === 'auth-key' && proof.device) {
        const { id, publicKey, label } = proof.device;
        const mayRegister = and(mayOpen, writable()) as SQL;
        const [reopened, , added, , rows, , cancelled] = await db.batch([
          ...cancelWithdrawal,
          // もう登録してある端末なら、知らせない
          recordNotice(
            db,
            deviceAdded,
            sql`${sessions} JOIN ${accounts} ON ${accounts.id} = ${sessions.accountId}`,
            and(
              mayRegister,
              sql`NOT EXISTS (SELECT 1 FROM devices AS known WHERE known.id = ${id})`,
            ),
          ).record,
          // 同じ端末の登録の送り直しは受け付ける。ほかの端末の行は変えない
          db
            .insert(devices)
            .select(
              sql`SELECT ${id}, ${accountId}, ${publicKey}, ${label}, ${now}, ${now}, NULL ${from} WHERE ${mayRegister}`,
            )
            .onConflictDoNothing({ target: devices.id }),
          openSession,
          endPending,
          cancel.record,
          ...cancel.rest,
        ]);
        if (rows.length === 0) return undefined;
        return [
          ...(reopened.length === 1 ? [withdrawalCancelled] : []),
          ...(added.length === 1 ? [deviceAdded] : []),
          ...(cancelled.length === 1 ? [resetCancelled] : []),
        ];
      }
      const [reopened, , rows, , cancelled] = await db.batch([
        ...cancelWithdrawal,
        openSession,
        endPending,
        cancel.record,
        ...cancel.rest,
        db
          .update(devices)
          .set({ lastUsedAt: now })
          .where(and(eq(devices.id, session.deviceId ?? ''), opened)),
      ]);
      if (rows.length === 0) return undefined;
      return [
        ...(reopened.length === 1 ? [withdrawalCancelled] : []),
        ...(cancelled.length === 1 ? [resetCancelled] : []),
      ];
    },

    async end(tokenHash) {
      const device = sql`SELECT device_id FROM sessions AS ended WHERE ended.token_hash = ${tokenHash}`;
      await db.batch([
        endPushes(device, sql`1`),
        db
          .delete(sessions)
          .where(or(eq(sessions.tokenHash, tokenHash), sql`${sessions.deviceId} = (${device})`)),
      ]);
    },

    async endOthers(change) {
      const { accountId, tokenHash, deviceId } = change.session;
      // セッションの切れた端末にも、宛先は残っている
      const otherDevices = sql`SELECT id FROM ${devices} WHERE ${devices.accountId} = ${accountId} AND ${devices.id} IS NOT ${deviceId}`;
      const { statements, recorded, outcomeOf } = limitedKeyChange(db, change, {
        due: sql`(EXISTS (SELECT 1 FROM sessions AS other WHERE other.account_id = ${accountId} AND other.token_hash <> ${tokenHash} AND other.expires_at > ${change.now}) OR ${connections.pushes(otherDevices)} OR ${connections.agents(accountId, change.now)})`,
        daily: endOthersCount(db, { accountId, now: change.now }),
      });
      const [decided, noticed] = await db.batch([
        ...statements,
        db
          .delete(sessions)
          .where(
            and(eq(sessions.accountId, accountId), ne(sessions.tokenHash, tokenHash), recorded),
          ),
        endPushes(otherDevices, recorded),
        ...endAgents(accountId, change.now, recorded),
      ]);
      return outcomeOf(decided, noticed);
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
  const { id, tokenHash, expiresAt, accountId, emailHmac, deviceId, emailVerifiedAt } = row;
  const base = { id, tokenHash, expiresAt };
  const verifiedBy = row.passkeyId === null ? 'email-code' : 'passkey';
  if (row.state === 'registration') {
    return emailHmac === null
      ? undefined
      : { ...base, state: row.state, emailHmac, emailVerifiedAt };
  }
  if (accountId === null) return undefined;
  return row.state === 'open'
    ? { ...base, state: row.state, accountId, deviceId, verifiedBy, emailVerifiedAt }
    : { ...base, state: row.state, accountId, verifiedBy, emailVerifiedAt };
}
