import { type AgentRestChange, MAX_AGENT_COUNTRIES } from '@torisetsu/domain/agent';
import { and, eq, gt, isNull, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { AgentRestStore, RestRefusal } from '../application/ports.ts';
import { reachesAssets } from './asset-scope.ts';
import { isPaused, pausedSince } from './pause.ts';
import { hasCountry } from './places.ts';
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

const {
  id: tokenId,
  accountId,
  vaultId,
  keyVersion,
  idleDays,
  assetScope,
  countries,
  anyCountry,
} = agentTokens;

/** 証しがなくてもできる変更か。`agent_tokens` の行を見る */
function isTightening(change: AgentRestChange): SQL {
  switch (change.change) {
    case 'pause':
    case 'forbid-country':
    case 'usual-countries':
      return sql`1`;
    case 'resume':
    case 'allow-country':
    case 'anywhere':
      return sql`0`;
    case 'idle':
      return change.idleDays === null
        ? sql`${idleDays} IS NULL`
        : sql`coalesce(${change.idleDays} <= ${idleDays}, 1)`;
    case 'assets':
      return reachesAssets(change.scope);
  }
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
    case 'assets':
      // まだ選んでいないものに「見せない」を選んだことも残す。画面で、もう選び直しを勧めないため
      return sql`${assetScope} IS ${change.scope}`;
    case 'allow-country':
      return hasCountry(change.country);
    case 'forbid-country':
      return sql`NOT ${hasCountry(change.country)}`;
    case 'anywhere':
      return sql`${anyCountry} = 1`;
    case 'usual-countries':
      return sql`${anyCountry} = 0`;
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
    case 'assets':
      return { assetScope: change.scope };
    case 'allow-country':
      return { countries: sql`ltrim(coalesce(${countries}, '') || ',' || ${change.country}, ',')` };
    case 'forbid-country':
      // すべて外すと空になる。NULL に戻すと、証しなしで、次に使った国を覚えさせられてしまう
      return {
        countries: sql`trim(replace(',' || ${countries} || ',', ${`,${change.country},`}, ','), ',')`,
      };
    case 'anywhere':
      return { anyCountry: true };
    case 'usual-countries':
      return { anyCountry: false };
  }
}

/** いつもの国を、もう 1 つ覚えられるか */
const hasRoom = sql`length(coalesce(${countries}, '')) < ${MAX_AGENT_COUNTRIES * 3 - 1}`;

/** 一時停止と、使わなかったら止めるまでの日数と、資産を見せる範囲と、使える国 (docs/stage-4.md) */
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
        ...(change.change === 'allow-country'
          ? [['too-many-countries', met(hasRoom)] as const]
          : []),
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
