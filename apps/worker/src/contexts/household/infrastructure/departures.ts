import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { DepartureAccess } from './conditions.ts';
import { dropMessages, NO_HANDOVER } from './handovers.ts';
import {
  householdDirectInvites,
  householdInvites,
  householdMembers,
  households,
} from './schema.ts';
import { withoutAccounts } from './takeovers.ts';

/**
 * 出る人が入れたものを、だれの分に数えるか (docs/stage-5.md の「容量」)。オーナー、いなければ先に参加した
 * 編集できる人、それもいなければ先に参加した人。だれも残らなければ NULL
 * @param leaving 出る人の ID を選ぶ問い合わせ
 */
export const heirOf = (vaultId: SQL, leaving: SQL) =>
  sql<
    string | null
  >`(SELECT heir.account_id FROM household_members AS heir JOIN households AS host ON host.vault_id = heir.vault_id WHERE heir.vault_id = ${vaultId} AND heir.ended_at IS NULL AND heir.account_id NOT IN (${leaving}) ORDER BY heir.account_id IS host.manager_id DESC, heir.role = 'edit' DESC, heir.joined_at, heir.account_id LIMIT 1)`;

/**
 * 消えるアカウントを、入っている共有の保管庫のすべてから外す文。アカウントを消す文と 1 つの batch で、
 * それより前に流す。だれも残らない保管庫は消す
 * @param accountIds アカウントの ID を選ぶ問い合わせ。identity が組み立てる
 */
export function leaveAllHouseholds(
  d1: D1Database,
  access: DepartureAccess,
  accountIds: SQL,
  now: number,
): [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]] {
  const db = drizzle(d1);
  const left = sql`FROM household_members AS gone WHERE gone.account_id IN (${accountIds}) AND gone.ended_at IS NULL`;
  const heir = heirOf(sql`gone.vault_id`, accountIds);
  const abandoned = sql`SELECT gone.vault_id ${left} AND ${heir} IS NULL`;
  const managed = sql`SELECT managed.vault_id FROM households AS managed WHERE managed.manager_id IN (${accountIds})`;
  return [
    // だれも残らない保管庫の分。数え直しとは、対象が重ならない
    access.releaseRecords(d1, abandoned),
    ...access.moveOwnership(
      d1,
      sql`SELECT gone.vault_id, gone.account_id AS from_id, ${heir} AS to_id ${left} AND ${heir} IS NOT NULL`,
    ),
    access.removeHouseholdWraps(d1, { accountIds, tokenIds: access.tokensOf(accountIds) }, sql`1`),
    db.delete(householdInvites).where(sql`${householdInvites.vaultId} IN (${managed})`),
    db
      .delete(householdDirectInvites)
      .where(
        sql`${householdDirectInvites.vaultId} IN (${managed}) OR ${householdDirectInvites.accountId} IN (${accountIds})`,
      ),
    dropMessages(d1, { accountIds }, sql`1`),
    access.deleteHouseholdVaults(d1, abandoned),
    // だれも確かめ直せないと、残った人が開けないままになるので、オーナーがいなくなれば印も消す
    db
      .update(households)
      .set({
        rotationDue: true,
        checkDue: sql`CASE WHEN ${households.managerId} IN (${accountIds}) THEN 0 ELSE ${households.checkDue} END`,
        endedAt: sql`CASE WHEN ${households.vaultId} IN (${abandoned}) THEN ${now} END`,
        managerId: sql`CASE WHEN ${households.managerId} IN (${accountIds}) THEN NULL ELSE ${households.managerId} END`,
        ...NO_HANDOVER,
        ...withoutAccounts(accountIds, now),
      })
      .where(sql`${households.vaultId} IN (SELECT gone.vault_id ${left})`),
    // 上の文が読むので、最後に終わらせる
    db
      .update(householdMembers)
      .set({ endedAt: now, endedBy: 'account-deleted' })
      .where(
        sql`${householdMembers.accountId} IN (${accountIds}) AND ${householdMembers.endedAt} IS NULL`,
      ),
  ];
}
