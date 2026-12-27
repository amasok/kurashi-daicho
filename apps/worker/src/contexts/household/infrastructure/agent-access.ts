import type { AgentEventKind } from '@torisetsu/domain/household';
import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import { dayOf, memberOf } from './conditions.ts';
import { householdCounts, householdEvents } from './schema.ts';

// エージェントが共有の保管庫を使うときの、household の表の条件と文。app/ が agent と vault に渡す

/**
 * その人のエージェントが、共有の保管庫を使ってよいか。いま開ける人で、オーナー自身か、オーナーが許した人。
 * オーナーがいないか、無効か、切り離されていれば、だれも使えない。保管庫で許しているかは、vault が確かめる
 */
export const agentMemberOf =
  (accountAttached: (accountId: SQL) => SQL) =>
  (accountId: SQL, vaultId: SQL): SQL =>
    sql`(${memberOf(accountId, vaultId)} AND EXISTS (SELECT 1 FROM household_members AS lent JOIN households AS lender ON lender.vault_id = lent.vault_id WHERE lent.vault_id = ${vaultId} AND lent.account_id = ${accountId} AND lent.ended_at IS NULL AND (lender.manager_id = lent.account_id OR lent.agent_allowed = 1) AND ${accountAttached(sql`lender.manager_id`)}))`;

/** 保管庫の名前の暗号文と、暗号化した鍵の版と、名前の版の JSON */
export const householdNameOf = (vaultId: SQL): SQL<string> =>
  sql`(SELECT json_object('content', titled.name, 'keyVersion', titled.name_key_version, 'version', titled.name_version) FROM households AS titled WHERE titled.vault_id = ${vaultId})`;

/** 1 日 (UTC) に、エージェントが共有の保管庫に書ける回数の、残りがあるか。アプリ全体で数える */
export const agentWritesLeft = (perDay: number, now: number): SQL =>
  sql`coalesce((SELECT counted.agent_writes FROM household_counts AS counted WHERE counted.day = ${dayOf(now)}), 0) < ${perDay}`;

/** エージェントが書いた知らせを残し、回数を数える文。記録を書く文と、同じ batch で流す */
export function noteAgentWrite(
  d1: D1Database,
  event: {
    readonly vaultId: string;
    readonly accountId: string;
    readonly keyVersion: number;
    readonly kind: AgentEventKind;
    readonly id: string;
    readonly content: string;
  },
  now: number,
  when: SQL,
): BatchItem<'sqlite'>[] {
  const db = drizzle(d1);
  const { vaultId, accountId, keyVersion, kind, id, content } = event;
  return [
    db
      .insert(householdEvents)
      .select(
        sql`SELECT ${vaultId}, ${now}, ${id}, ${kind}, ${accountId}, ${keyVersion}, ${content} WHERE ${when}`,
      ),
    // `operation_id` は、いま重さを数えたかを見分ける印なので、書き替えない
    db
      .insert(householdCounts)
      .select(sql`SELECT ${dayOf(now)}, 0, '', 1 WHERE ${when}`)
      .onConflictDoUpdate({
        target: householdCounts.day,
        set: { agentWrites: sql`${householdCounts.agentWrites} + 1` },
      }),
  ];
}
