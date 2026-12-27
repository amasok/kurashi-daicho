import { and, eq, gt, isNull, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { AgentSession, AgentSessionStore, EditAction } from '../application/ports.ts';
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

/** 1 人が、1 日 (UTC) に書ける回数 */
export interface WriteLimits {
  /** 足すか直す */
  readonly writes: number;
  readonly deletes: number;
}
type WriteCount = keyof WriteLimits;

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

/**
 * その日 (UTC) の回数。止めたトークンの分も足す。日付の変わり目に、前の日の要求が後から届いても、
 * 回数を 1 に戻さない。新しいほうの日に数える
 * @param accountId 渡せば、その人の分だけ
 */
const usedToday = (kind: 'calls' | WriteCount, now: number, accountId?: string): SQL =>
  sql`(SELECT coalesce(sum(${sql.raw(`used.${kind}`)}), 0) FROM agent_tokens AS used WHERE used.last_used_day >= ${dayOf(now)}${accountId === undefined ? sql`` : sql` AND used.account_id = ${accountId}`})`;

const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

type WriteAction = 'add' | EditAction;

const { canAdd, canDelete } = agentTokens;
/** 要る許可と、数える列 */
const WRITES: Record<WriteAction, { readonly needs: SQL; readonly counts: WriteCount }> = {
  add: { needs: sql`${canAdd}`, counts: 'writes' },
  edit: { needs: sql`${canAdd}`, counts: 'writes' },
  empty: { needs: sql`${canAdd} AND ${canDelete}`, counts: 'writes' },
  delete: { needs: sql`${canDelete}`, counts: 'deletes' },
};

/**
 * 製品を書く文に入れる条件と、一緒に数える文。すること (`action`) ごとに違う。app/ が library に渡す
 * @param limits その人のトークンを、止めたものも足して数える
 */
export function agentWriting(d1: D1Database, standing: AgentStanding, limits: WriteLimits) {
  const db = drizzle(d1);
  return (action: WriteAction) => {
    const { needs, counts } = WRITES[action];
    return {
      open: agentOpen(standing),
      writable: (session: AgentSession): SQL =>
        sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${eq(id, session.id)} AND ${needs})`,
      withinLimit: ({ accountId: owner }: AgentSession, now: number): SQL =>
        sql`${usedToday(counts, now, owner)} < ${limits[counts]}`,
      /** 同じ要求で、先に `countCall` が日付をそろえている */
      count: (session: AgentSession, _now: number, when: SQL) =>
        db
          .update(agentTokens)
          .set({ [counts]: sql`${agentTokens[counts]} + 1` })
          .where(and(eq(id, session.id), when)),
    };
  };
}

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
          name: agentTokens.name,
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
      const today = dayOf(now);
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
              sql`${usedToday('calls', now, session.accountId)} < ${limits.perAccount}`,
              sql`${usedToday('calls', now)} < ${limits.all}`,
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
