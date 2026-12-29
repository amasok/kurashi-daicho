import type { AgentRestChange } from '@torisetsu/domain/agent';
import { and, eq, gt, isNull, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { AgentRestStore, RestRefusal } from '../application/ports.ts';
import { isPaused, pausedSince } from './pause.ts';
import { agentTokens } from './schema.ts';
import type { AgentAccess } from './token-store.ts';
import type { VaultSettingAccess } from './vault-setting-store.ts';

/** ほかのコンテキストの表を読み書きする文と、その条件。それぞれのコンテキストが組み立て、app/ が渡す */
export type RestAccess = Pick<
  VaultSettingAccess,
  'sessionOpen' | 'sessionWritable' | 'authKeyMatches' | 'withinLimit' | 'countOperation'
> &
  Pick<AgentAccess, 'personalVaultOpenable'>;

type Outcome = 'done' | RestRefusal;

const { id: tokenId, accountId, vaultId, keyVersion, idleDays } = agentTokens;

/** 証しがなくてもできる変更か。`agent_tokens` の行を見る */
function isTightening(change: AgentRestChange): SQL {
  if (change.change !== 'idle') return change.change === 'pause' ? sql`1` : sql`0`;
  return change.idleDays === null
    ? sql`${idleDays} IS NULL`
    : sql`coalesce(${change.idleDays} <= ${idleDays}, 1)`;
}

/** もうそうなっているか */
function isAlready(change: AgentRestChange, now: number): SQL {
  switch (change.change) {
    case 'pause':
      return isPaused(now);
    case 'resume':
      return sql`NOT ${isPaused(now)}`;
    case 'idle':
      return sql`${idleDays} IS ${change.idleDays}`;
  }
}

function valuesOf(change: AgentRestChange, now: number) {
  switch (change.change) {
    case 'pause':
      return { pausedAt: now };
    case 'resume':
      return { pausedAt: null, resumedAt: now };
    case 'idle':
      // もう止まっているものは、止めたままにする。日数を長くしただけで、再開させないため
      return { idleDays: change.idleDays, pausedAt: pausedSince(now) };
  }
}

/** 一時停止と、使わなかったら止めるまでの日数 (docs/stage-4.md の「一時停止」) */
export function agentRestStore(d1: D1Database, access: RestAccess): AgentRestStore {
  const db = drizzle(d1);
  return {
    async change(session, id, change, authKeyHash, now) {
      const own = and(
        eq(tokenId, id),
        eq(accountId, session.accountId),
        isNull(agentTokens.stoppedAt),
        gt(agentTokens.expiresAt, now),
      );
      const met = (condition: SQL) =>
        sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${own} AND ${condition})`;
      const current = access.personalVaultOpenable(
        sql`${accountId}`,
        sql`${vaultId}`,
        sql`${keyVersion}`,
      );
      const checks: (readonly [Outcome, SQL])[] = [
        ['unauthenticated', access.sessionOpen(session, now)],
        ['not-found', met(sql`1`)],
        ...(authKeyHash === null
          ? [['proof-rejected', met(isTightening(change))] as const]
          : [
              ['read-only', access.sessionWritable(session, now)] as const,
              ['proof-rejected', access.authKeyMatches({ session, authKeyHash })] as const,
              ['vault-key-changed', met(current)] as const,
            ]),
        ['done', met(sql`NOT (${isAlready(change, now)})`)],
        ...(authKeyHash === null ? [] : [['daily-limit', access.withinLimit(now)] as const]),
      ];
      const outcome = sql<Outcome | null>`CASE ${sql.join(
        // 名前はコードの中の決まった文字だけ
        checks.map(
          ([name, condition]) => sql`WHEN (${condition}) IS NOT TRUE THEN ${sql.raw(`'${name}'`)}`,
        ),
        sql` `,
      )} END`;
      const decide = db.select({ outcome }).from(sql`(SELECT 1)`);
      const write = (when: SQL) =>
        db.update(agentTokens).set(valuesOf(change, now)).where(and(own, when));
      if (authKeyHash === null) {
        const [[decided]] = await db.batch([decide, write(sql`${outcome} IS NULL`)]);
        return decided?.outcome ?? 'done';
      }
      const { count, counted } = access.countOperation(d1, now, outcome);
      const [[decided]] = await db.batch([decide, count, write(counted)]);
      return decided?.outcome ?? 'done';
    },
  };
}
