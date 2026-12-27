import type { AgentVaultSetting } from '@torisetsu/domain/agent';
import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { OpenSession } from '../../identity/index.ts';
import type { AgentVaultStore, SettingRefusal } from '../application/ports.ts';

/** ほかのコンテキストの表を読み書きする文と、その条件。それぞれのコンテキストが組み立て、app/ が渡す */
export interface VaultSettingAccess {
  readonly sessionOpen: (session: OpenSession, now: number) => SQL;
  readonly sessionWritable: (session: OpenSession, now: number) => SQL;
  readonly authKeyMatches: (proven: {
    readonly session: OpenSession;
    readonly authKeyHash: string;
  }) => SQL;
  /** その人の、自分だけの保管庫の ID。なければ NULL */
  readonly personalVaultOf: (accountId: string) => SQL;
  readonly agentSettingOf: (setting: AgentVaultSetting, vaultId: SQL) => SQL<number>;
  readonly setAgentSetting: (
    d1: D1Database,
    setting: AgentVaultSetting,
    change: { readonly vaultId: SQL; readonly allowed: boolean },
    when: SQL,
  ) => BatchItem<'sqlite'>;
  /** 許すのと止めるのを繰り返して、数えていない行を書かせないように、許すほうを数える */
  readonly withinLimit: (now: number) => SQL;
  readonly countOperation: (
    d1: D1Database,
    now: number,
    outcome: SQL,
  ) => {
    readonly count: BatchItem<'sqlite'>;
    readonly counted: SQL;
  };
}

type Outcome = 'done' | SettingRefusal;

/** 自分だけの保管庫の、エージェントの設定 */
export function agentVaultStore(d1: D1Database, access: VaultSettingAccess): AgentVaultStore {
  const db = drizzle(d1);
  return {
    async read(session, now) {
      const vaultId = access.personalVaultOf(session.accountId);
      const [found] = await db
        .select({
          exists: sql<number>`${vaultId} IS NOT NULL AND ${access.sessionOpen(session, now)}`,
          access: access.agentSettingOf('access', vaultId).mapWith(Boolean),
          people: access.agentSettingOf('people', vaultId).mapWith(Boolean),
        })
        .from(ONE_ROW);
      if (found?.exists !== 1) return undefined;
      return { access: found.access, people: found.people };
    },

    async set(session, setting, change, now) {
      const { allowed } = change;
      const vaultId = access.personalVaultOf(session.accountId);
      const checks: (readonly [Outcome, SQL])[] = [
        ['unauthenticated', access.sessionOpen(session, now)],
        ['read-only', access.sessionWritable(session, now)],
        ...(change.allowed
          ? [
              [
                'proof-rejected',
                access.authKeyMatches({ session, authKeyHash: change.authKeyHash }),
              ] as const,
            ]
          : []),
        ['not-found', sql`${vaultId} IS NOT NULL`],
        ['done', sql`${access.agentSettingOf(setting, vaultId)} <> ${Number(allowed)}`],
        ...(allowed ? [['daily-limit', access.withinLimit(now)] as const] : []),
      ];
      const outcome = sql<Outcome | null>`CASE ${sql.join(
        // 名前はコードの中の決まった文字だけ
        checks.map(
          ([name, condition]) => sql`WHEN (${condition}) IS NOT TRUE THEN ${sql.raw(`'${name}'`)}`,
        ),
        sql` `,
      )} END`;
      const write = (when: SQL) => access.setAgentSetting(d1, setting, { vaultId, allowed }, when);
      if (!allowed) {
        const [[decided]] = await db.batch([
          db.select({ outcome }).from(ONE_ROW),
          write(sql`${outcome} IS NULL`),
        ]);
        return decided?.outcome ?? 'done';
      }
      const { count, counted } = access.countOperation(d1, now, outcome);
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        count,
        write(counted),
      ]);
      return decided?.outcome ?? 'done';
    },
  };
}

/** 表を読まずに、式の値だけを選ぶとき */
const ONE_ROW = sql`(SELECT 1)`;
