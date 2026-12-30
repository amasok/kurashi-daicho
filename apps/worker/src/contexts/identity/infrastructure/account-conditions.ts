import { DETACHED_LIFETIME } from '@torisetsu/domain/identity';
import { and, eq, gt, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import { accounts, devices, sessions } from './schema.ts';

type DetachedBy = NonNullable<typeof accounts.$inferSelect.detachedBy>;

/** 使えるアカウント。無効にしたもの、退会したもの、切り離して残す日数を過ぎたものは使えない */
export function usable(now: number): SQL {
  return and(reachable(now), notWithdrawn()) as SQL;
}

/** 鍵を開けば使えるアカウント。`usable` に、取り消せる退会を足したもの。鍵待ちの間だけに使う */
export function reachable(now: number): SQL {
  return and(isNull(accounts.disabledAt), kept(now)) as SQL;
}

/** 退会していない。アカウントのない行 (LEFT JOIN) も選ぶ */
export function notWithdrawn(): SQL {
  return or(isNull(accounts.detachedBy), ne(accounts.detachedBy, 'withdrawal')) as SQL;
}

/**
 * アドレスを、まだだれかが持っている。切り離したものも、残しておく間は数える。新しい人が登録して、
 * 退会の取り消しや、作り直しの付け戻しができなくなることを防ぐため
 */
export function emailTaken(emailHmac: string, now: number): SQL {
  return sql`EXISTS (SELECT 1 FROM accounts AS taken WHERE taken.email_hmac = ${emailHmac} AND (taken.detached_at IS NULL OR taken.detached_at > ${now - DETACHED_LIFETIME}))`;
}

/** 切り離していないか、切り離してから残しておく間。これを過ぎたものは cleanup.ts が消す */
export function kept(now: number): SQL {
  return or(isNull(accounts.detachedAt), gt(accounts.detachedAt, now - DETACHED_LIFETIME)) as SQL;
}

/** 付け戻しで切り離した印 */
export const RESTORED: DetachedBy = 'restore';

/**
 * 変えてよいアカウント。付け戻しで切り離したものは、見ることと書き出すことだけができる
 * @param restored いつも `RESTORED`。使い回す文では、値として渡す
 */
export function writable(restored: SQL | typeof RESTORED = RESTORED): SQL {
  return or(isNull(accounts.detachedBy), ne(accounts.detachedBy, restored)) as SQL;
}

/** `openSession` の条件で読む表 */
export const OPEN_SESSION_TABLES = sql`${sessions} JOIN ${accounts} ON ${accounts.id} = ${sessions.accountId} LEFT JOIN ${devices} ON ${devices.id} = ${sessions.deviceId}`;

/** 開いたセッションが続いていて、アカウントも端末もまだ使える */
export function openSession(session: { tokenHash: string; accountId: string }, now: number): SQL {
  return and(
    eq(sessions.tokenHash, session.tokenHash),
    eq(sessions.state, 'open'),
    gt(sessions.expiresAt, now),
    eq(accounts.id, session.accountId),
    usable(now),
    isNull(devices.removedAt),
  ) as SQL;
}

/**
 * ほかのコンテキストの文に入れる、開いたセッションの条件。確かめた後に、ログアウトや
 * 無効にする操作が割り込んでも書かせない。app/ が渡す (docs/architecture.md)
 */
export const sessionConditions = {
  sessionOpen: (session: { tokenHash: string; accountId: string }, now: number): SQL =>
    sql`EXISTS (SELECT 1 FROM ${OPEN_SESSION_TABLES} WHERE ${openSession(session, now)})`,
  sessionWritable: (session: { tokenHash: string; accountId: string }, now: number): SQL =>
    sql`EXISTS (SELECT 1 FROM ${OPEN_SESSION_TABLES} WHERE ${and(openSession(session, now), writable())})`,
};

/** ほかのコンテキストの文に入れる、無効にも切り離しにもなっていないアカウントの条件 */
export function accountAttached(accountId: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM ${accounts} WHERE ${and(sql`${accounts.id} = ${accountId}`, isNull(accounts.disabledAt), isNull(accounts.detachedAt))})`;
}

/** ほかのコンテキストの文に入れる、アカウントを切り離した理由。切り離していなければ NULL */
export const detachedByOf = (accountId: SQL): SQL<DetachedBy | null> =>
  sql`(SELECT cut.detached_by FROM accounts AS cut WHERE cut.id = ${accountId})`;

/** ほかのコンテキストの文に入れる、外していない端末と、無効にも切り離しにもなっていない持ち主 */
export const LIVE_DEVICES = sql`SELECT owned.id AS device_id, owned.account_id FROM devices AS owned JOIN accounts AS owner ON owner.id = owned.account_id WHERE owned.removed_at IS NULL AND owner.disabled_at IS NULL AND owner.detached_at IS NULL`;

/** ほかのコンテキストの文に入れる、その場で示した authKey が合うかの条件 */
export function authKeyMatches({
  session,
  authKeyHash,
}: {
  session: { accountId: string };
  authKeyHash: string;
}): SQL {
  return sql`EXISTS (SELECT 1 FROM ${accounts} WHERE ${and(eq(accounts.id, session.accountId), eq(accounts.authKeyHash, authKeyHash))})`;
}
