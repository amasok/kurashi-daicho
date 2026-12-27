import { and, eq, gt, isNull, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { AgentSession, AgentSessionStore } from '../application/ports.ts';
import { agentTokens } from './schema.ts';

/** identity と vault の表を読む条件。それぞれのコンテキストが組み立て、app/ が渡す */
export interface AgentStanding {
  /** 無効にも、切り離しにもなっていない */
  readonly accountAttached: (accountId: SQL) => SQL;
  readonly vaultOpenable: (accountId: SQL, vaultId: SQL, keyVersion: SQL) => SQL;
  /** トークンで包んだ鍵。なければ NULL */
  readonly agentWrapOf: (tokenId: SQL, vaultId: SQL, keyVersion: SQL) => SQL<string | null>;
}

/** 1 日 (UTC) に道具を呼べる回数 */
export interface CallLimits {
  /** 1 人。その人のトークンを、止めたものも足して数える */
  readonly perAccount: number;
  /** アプリ全体 */
  readonly all: number;
}

const { id, accountId, vaultId, keyVersion } = agentTokens;
const COLUMNS = {
  account: sql`${accountId}`,
  vault: sql`${vaultId}`,
  keyVersion: sql`${keyVersion}`,
} as const;

const wrapOf = ({ agentWrapOf }: AgentStanding) =>
  agentWrapOf(sql`${id}`, COLUMNS.vault, COLUMNS.keyVersion);

/** トークンの行が、いま使えるものか */
const usable = (standing: AgentStanding, now: number) =>
  and(
    isNull(agentTokens.stoppedAt),
    gt(agentTokens.expiresAt, now),
    standing.accountAttached(COLUMNS.account),
    standing.vaultOpenable(COLUMNS.account, COLUMNS.vault, COLUMNS.keyVersion),
    sql`${wrapOf(standing)} IS NOT NULL`,
  );

/** 製品を読む文に入れる、トークンがまだ使えるかの条件。app/ が library に渡す */
export const agentOpen =
  (standing: AgentStanding) =>
  (session: AgentSession, now: number): SQL =>
    sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${and(
      eq(id, session.id),
      eq(vaultId, session.vaultId),
      usable(standing, now),
    )})`;

export function agentSessionStore(
  d1: D1Database,
  standing: AgentStanding,
  limits: CallLimits,
): AgentSessionStore {
  const db = drizzle(d1);
  return {
    async find(lookup, now) {
      const [token] = await db
        .select({
          id,
          accountId,
          vaultId,
          keyVersion,
          keyWrap: wrapOf(standing),
          canAdd: agentTokens.canAdd,
          canDelete: agentTokens.canDelete,
        })
        .from(agentTokens)
        .where(and(eq(agentTokens.lookup, lookup), usable(standing, now)));
      if (!token) return undefined;
      const { keyWrap, ...rest } = token;
      return keyWrap === null ? undefined : { ...rest, keyWrap };
    },

    async countCall(session, now) {
      const today = new Date(now).toISOString().slice(0, 10);
      // 日付の変わり目に、前の日の要求が後から届いても、回数を 1 に戻さない。新しいほうの日に数える
      const callsToday = (whose = sql`1`) =>
        sql`(SELECT coalesce(sum(used.calls), 0) FROM agent_tokens AS used WHERE used.last_used_day >= ${today} AND ${whose})`;
      const count = (column: SQL, added: 0 | 1) =>
        sql`CASE WHEN ${agentTokens.lastUsedDay} >= ${today} THEN ${column} + ${added} ELSE ${added} END`;
      const open = agentOpen(standing)(session, now);
      const [counted, [token]] = await db.batch([
        db
          .update(agentTokens)
          .set({
            lastUsedDay: sql`max(coalesce(${agentTokens.lastUsedDay}, ''), ${today})`,
            calls: count(sql`${agentTokens.calls}`, 1),
            writes: count(sql`${agentTokens.writes}`, 0),
            deletes: count(sql`${agentTokens.deletes}`, 0),
          })
          .where(
            and(
              eq(id, session.id),
              open,
              sql`${callsToday(sql`used.account_id = ${session.accountId}`)} < ${limits.perAccount}`,
              sql`${callsToday()} < ${limits.all}`,
            ),
          )
          .returning({ id }),
        db.select({ open: sql<number>`${open}` }).from(sql`(SELECT 1)`),
      ]);
      if (counted.length === 1) return 'counted';
      return token?.open === 1 ? 'daily-limit' : 'unauthenticated';
    },
  };
}
