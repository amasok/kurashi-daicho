import type { AgentVaultSetting } from '@torisetsu/domain/agent';
import type { HouseholdEventKind } from '@torisetsu/domain/household';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { AgentChange, AgentSettingStore, Outcome } from '../application/ports.ts';
import {
  countOperation,
  firstUnmet,
  type HouseholdAccess,
  type HouseholdSettings,
  memberOf,
  ONE_ROW,
  permitted,
  proof,
  standing,
  toOutcome,
  WEIGHTS,
  withinLimit,
} from './conditions.ts';
import { householdEvents, householdMembers } from './schema.ts';

/** vault の表を書き替える文。app/ が渡す */
export interface AgentSettingAccess {
  readonly setAgentSetting: (
    d1: D1Database,
    setting: AgentVaultSetting,
    change: { readonly vaultId: SQL; readonly allowed: boolean },
    when: SQL,
  ) => BatchItem<'sqlite'>;
}

export function agentSettingStore(
  d1: D1Database,
  access: HouseholdAccess & AgentSettingAccess,
  { weightPerDay }: HouseholdSettings,
): AgentSettingStore {
  const db = drizzle(d1);

  /** @param target 変えるもの。`isDue` は、まだその値になっていないか */
  async function set(
    session: Parameters<AgentSettingStore['setVault']>[0],
    vault: string,
    change: AgentChange,
    now: number,
    target: {
      readonly kind: HouseholdEventKind;
      readonly accountId: string;
      readonly exists: SQL;
      readonly isDue: SQL;
      readonly write: (when: SQL) => BatchItem<'sqlite'>;
    },
  ): Promise<Outcome> {
    const { accountId } = session;
    const { event } = change;
    const vaultId = sql`${vault}`;
    const checks: Parameters<typeof firstUnmet<Outcome>>[0] = [
      ...(change.allowed
        ? proof(access, { session, now, authKeyHash: change.authKeyHash })
        : standing(access, session, now)),
      ['not-found', memberOf(accountId, vaultId)],
      ['not-allowed', permitted(accountId, vaultId, 'configure-agents')],
      ['not-found', target.exists],
      ['done', target.isDue],
      ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${event.keyVersion}`],
    ];
    // 知らせを先に置く。設定を書き替えると、条件が変わるため
    const write = (when: SQL) =>
      [
        db
          .insert(householdEvents)
          .select(
            sql`SELECT ${vaultId}, ${now}, ${event.id}, ${target.kind}, ${target.accountId}, ${event.keyVersion}, ${event.content} WHERE ${when}`,
          ),
        target.write(when),
      ] as const;
    // 止めるほうは、1 日の上限に達していてもできる
    if (!change.allowed) {
      const outcome = firstUnmet(checks);
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        ...write(sql`${outcome} IS NULL`),
      ]);
      return toOutcome(decided);
    }
    const outcome = firstUnmet([
      ...checks,
      ['daily-limit', withinLimit(WEIGHTS.change, weightPerDay, now)],
    ]);
    const { decide, count, counted } = countOperation(d1, WEIGHTS.change, now, outcome);
    const [[decided]] = await db.batch([decide, count, ...write(counted)]);
    return toOutcome(decided);
  }

  return {
    setVault(session, vault, setting, change, now) {
      const vaultId = sql`${vault}`;
      const { allowed } = change;
      return set(session, vault, change, now, {
        kind: 'agents-changed',
        accountId: session.accountId,
        exists: sql`1`,
        isDue: sql`${access.agentSettingOf(setting, vaultId)} <> ${Number(allowed)}`,
        write: (when) => access.setAgentSetting(d1, setting, { vaultId, allowed }, when),
      });
    },

    setMember(session, vault, memberId, change, now) {
      const { allowed } = change;
      const target = (condition: SQL) =>
        sql`EXISTS (SELECT 1 FROM household_members AS target WHERE target.vault_id = ${vault} AND target.account_id = ${memberId} AND target.account_id <> ${session.accountId} AND target.ended_at IS NULL AND ${condition})`;
      return set(session, vault, change, now, {
        kind: 'agent-allowed',
        accountId: memberId,
        exists: target(sql`1`),
        isDue: target(sql`target.agent_allowed <> ${Number(allowed)}`),
        write: (when) =>
          db
            .update(householdMembers)
            .set({ agentAllowed: allowed })
            .where(
              and(
                eq(householdMembers.vaultId, vault),
                eq(householdMembers.accountId, memberId),
                when,
              ),
            ),
      });
    },
  };
}
