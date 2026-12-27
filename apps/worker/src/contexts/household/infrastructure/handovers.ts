import { and, asc, eq, type SQL, sql } from 'drizzle-orm';
import { type DrizzleD1Database, drizzle } from 'drizzle-orm/d1';
import { householdHandovers, households } from './schema.ts';

// オーナーを譲る頼みと伝言のうち、ほかの操作の文に入れるもの (docs/stage-5.md の「オーナーを譲る」)

/** 頼みを消す値。人の並びか鍵を替える文に添える */
export const NO_HANDOVER = {
  handoverId: null,
  handoverTo: null,
  handoverExpiresAt: null,
  handoverAcceptedAt: null,
} as const;

/** 作るときの、頼みの列の値 */
export const NO_HANDOVER_VALUES = sql`NULL, NULL, NULL, NULL`;

/** `households` をほかに書かないときに、頼みだけを消す文。頼みがなければ、1 行も書かない */
export const dropHandover = (d1: D1Database, vaultId: string, when: SQL) =>
  drizzle(d1)
    .update(households)
    .set(NO_HANDOVER)
    .where(and(eq(households.vaultId, vaultId), sql`${households.handoverId} IS NOT NULL`, when));

/** もうメンバーでない人への伝言を消す文 */
export const dropMessages = (
  d1: D1Database,
  { accountIds, vaultId }: { readonly accountIds: SQL; readonly vaultId?: string },
  when: SQL,
) =>
  drizzle(d1)
    .delete(householdHandovers)
    .where(
      and(
        vaultId === undefined
          ? // 主キーのはじめの列で絞る
            sql`${householdHandovers.vaultId} IN (SELECT gone.vault_id FROM household_members AS gone WHERE gone.account_id IN (${accountIds}))`
          : eq(householdHandovers.vaultId, vaultId),
        sql`${householdHandovers.accountId} IN (${accountIds})`,
        when,
      ),
    );

/** 生きている頼み。オーナーと、頼まれた人にだけ見せる */
export const selectHandoverRequests = (
  db: DrizzleD1Database,
  accountId: string,
  now: number,
  allowed: SQL,
) =>
  db
    .select({
      vaultId: households.vaultId,
      request: {
        id: sql<string>`${households.handoverId}`,
        accountId: sql<string>`${households.handoverTo}`,
        expiresAt: sql<number>`${households.handoverExpiresAt}`,
        acceptedAt: households.handoverAcceptedAt,
      },
    })
    .from(households)
    .where(
      and(
        sql`${households.vaultId} IN (SELECT mine.vault_id FROM household_members AS mine WHERE mine.account_id = ${accountId} AND mine.ended_at IS NULL)`,
        sql`${households.handoverId} IS NOT NULL AND ${households.handoverExpiresAt} > ${now}`,
        sql`${accountId} IN (${households.managerId}, ${households.handoverTo})`,
        allowed,
      ),
    );

/** 自分への伝言。代の順 */
export const selectHandoverMessages = (db: DrizzleD1Database, accountId: string, allowed: SQL) =>
  db
    .select({
      vaultId: householdHandovers.vaultId,
      message: {
        term: householdHandovers.term,
        managerId: householdHandovers.managerId,
        keyVersion: householdHandovers.keyVersion,
        content: householdHandovers.content,
      },
    })
    .from(householdHandovers)
    .where(
      and(
        sql`${householdHandovers.vaultId} IN (SELECT mine.vault_id FROM household_members AS mine WHERE mine.account_id = ${accountId} AND mine.ended_at IS NULL)`,
        eq(householdHandovers.accountId, accountId),
        allowed,
      ),
    )
    .orderBy(asc(householdHandovers.vaultId), asc(householdHandovers.term));
