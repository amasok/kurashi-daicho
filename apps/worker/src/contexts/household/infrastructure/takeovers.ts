import { TAKEOVER } from '@torisetsu/domain/household';
import { and, eq, or, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { Notice, OpenSession } from '../../identity/index.ts';
import type { HouseholdAccess } from './conditions.ts';
import { households } from './schema.ts';

// あとを頼む人と引き継ぎの申し出のうち、ほかの操作の文に入れるもの (docs/takeover.md)。
// 取りやめでは `takeover_at` を残す。次に申し出られる日を決めるため

/** 申し出を消す値 */
export const NO_TAKEOVER = { takeoverId: null, takeoverAt: null, takeoverReadyAt: null } as const;

/** 選んだことと申し出を消す値 */
export const NO_SUCCESSOR = { successorId: null, ...NO_TAKEOVER } as const;

/** 作るときの、選んだことと申し出の列の値 */
export const NO_SUCCESSOR_VALUES = sql`NULL, NULL, NULL, NULL`;

const CANCELLED = { takeoverId: null, takeoverReadyAt: null } as const;

/** 名簿と一緒に書く値。申し出は取りやめになる。違う人に替えたら、その人を待たせない */
export const chosen = (successor: string | undefined) =>
  successor === undefined
    ? NO_SUCCESSOR
    : {
        ...CANCELLED,
        successorId: successor,
        takeoverAt: sql`CASE WHEN ${households.successorId} = ${successor} THEN ${households.takeoverAt} END`,
      };

/** 知らせを待っているか、替えられる日の前か、替えられる間の申し出 */
export const alive = (now: number): SQL =>
  sql`(${households.takeoverId} IS NOT NULL AND CASE WHEN ${households.takeoverReadyAt} IS NULL THEN ${households.takeoverAt} > ${now - TAKEOVER.noticeWithin} ELSE ${households.takeoverReadyAt} > ${now - TAKEOVER.lifetime} END)`;

/** もう替えられない申し出と、次に申し出られるようになった取りやめ */
export const settled = (now: number): SQL =>
  sql`(${households.takeoverAt} <= ${now - TAKEOVER.noticeWithin} AND ${households.takeoverReadyAt} IS NULL) OR ${households.takeoverReadyAt} <= ${now - TAKEOVER.lifetime}`;

/** 出る人が選ばれた人なら、選んだことと申し出を消す値 */
export const withoutSuccessor = (leaving: SQL) => {
  const kept = (column: SQL) =>
    sql`CASE WHEN ${households.successorId} IN (${leaving}) THEN NULL ELSE ${column} END`;
  return {
    successorId: kept(sql`${households.successorId}`),
    takeoverId: kept(sql`${households.takeoverId}`),
    takeoverAt: kept(sql`${households.takeoverAt}`),
    takeoverReadyAt: kept(sql`${households.takeoverReadyAt}`),
  };
};

/** アカウントが消えるときの値。オーナーが消えたら、待つのは、はじめの日と、いまから 7 日後の、早いほうまで */
export const withoutAccounts = (accountIds: SQL, now: number) => {
  const soon = now + TAKEOVER.waitWithoutOwner;
  return {
    ...withoutSuccessor(accountIds),
    takeoverReadyAt: sql`CASE WHEN ${households.successorId} IN (${accountIds}) THEN NULL WHEN ${households.managerId} IN (${accountIds}) AND ${alive(now)} THEN min(coalesce(${households.takeoverReadyAt}, ${soon}), ${soon}) ELSE ${households.takeoverReadyAt} END`,
  };
};

/**
 * 権限を下げたときに流す文。下げられた人が選ばれていたら、選んだことも消す。
 * ほかの人でも、オーナーが使っているので、申し出は取りやめる。どちらもなければ、1 行も書かない
 */
export const lowered = (d1: D1Database, vaultId: string, memberId: string, when: SQL) =>
  drizzle(d1)
    .update(households)
    .set({ ...withoutSuccessor(sql`${memberId}`), ...CANCELLED })
    .where(
      and(
        eq(households.vaultId, vaultId),
        or(eq(households.successorId, memberId), sql`${households.takeoverId} IS NOT NULL`),
        when,
      ),
    );

/** 開いたオーナーの保管庫にある、生きている申し出。切り離したアカウントでも選ぶ */
const offersTo = (access: HouseholdAccess, session: OpenSession, now: number): SQL =>
  sql`${households.vaultId} IN (SELECT mine.vault_id FROM household_members AS mine WHERE mine.account_id = ${session.accountId} AND mine.ended_at IS NULL) AND ${households.managerId} = ${session.accountId} AND ${alive(now)} AND ${access.sessionOpen(session, now)}`;

export const selectOffers = (
  d1: D1Database,
  access: HouseholdAccess,
  session: OpenSession,
  now: number,
) =>
  drizzle(d1)
    .select({ id: sql<string>`${households.takeoverId}` })
    .from(households)
    .where(offersTo(access, session, now));

/** 読んだ申し出を取りやめにする。先に替わっていたら、何も書かない */
export async function cancelOffers(
  d1: D1Database,
  access: HouseholdAccess,
  session: OpenSession,
  offers: readonly { readonly id: string }[],
  now: number,
): Promise<void> {
  const found = sql`${offersTo(access, session, now)} AND ${households.takeoverId} IN (SELECT offer.value FROM json_each(${JSON.stringify(offers.map(({ id }) => id))}) AS offer)`;
  const db = drizzle(d1);
  await db.batch([
    access.removeNotices(
      d1,
      sql`SELECT ${households.takeoverId} FROM ${households} WHERE ${found}`,
    ),
    db.update(households).set(CANCELLED).where(found),
  ]);
}

/** identity の文に入れる、その知らせの申し出が、まだあるか。app/ が渡す */
export const offerNoticed = (accountId: SQL, noticeId: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM households AS asked WHERE asked.manager_id = ${accountId} AND asked.takeover_id = ${noticeId})`;

/** 申し出の知らせをオーナーに送れたので、待つ日数を数え始める文。app/ が渡す */
export const startWaiting = (d1: D1Database, { id, accountId, createdAt }: Notice, now: number) =>
  drizzle(d1)
    .update(households)
    .set({ takeoverReadyAt: now + TAKEOVER.wait })
    .where(
      and(
        eq(households.managerId, accountId),
        eq(households.takeoverId, id),
        eq(households.takeoverAt, createdAt),
        sql`${households.takeoverReadyAt} IS NULL`,
        alive(now),
      ),
    );
