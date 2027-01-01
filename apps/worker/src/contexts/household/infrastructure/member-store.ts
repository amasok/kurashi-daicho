import type { HouseholdEventKind } from '@torisetsu/domain/household';
import { and, eq, isNull, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { MemberStore, Outcome, Refusal } from '../application/ports.ts';
import {
  countOperation,
  type DepartureAccess,
  firstUnmet,
  type HouseholdAccess,
  type HouseholdSettings,
  hostIs,
  joinedTo,
  latestOf,
  memberOf,
  ONE_ROW,
  permitted,
  proof,
  standing,
  toOutcome,
  versionBefore,
  WEIGHTS,
  withinLimit,
} from './conditions.ts';
import { heirOf } from './departures.ts';
import { dropHandover, dropMessages, NO_HANDOVER } from './handovers.ts';
import { rosterFollows, rosterValues } from './roster.ts';
import {
  householdDirectInvites,
  householdEvents,
  householdInvites,
  householdMembers,
  households,
} from './schema.ts';
import { lowered, NO_SUCCESSOR, withoutSuccessor } from './takeovers.ts';

/** 人と名前と権限を変える操作。どれも、判定の元を書き替える文を、batch の最後に置く */
export function memberStore(
  d1: D1Database,
  access: HouseholdAccess & DepartureAccess,
  { weightPerDay }: HouseholdSettings,
): MemberStore {
  const db = drizzle(d1);

  const addEvent = (
    kind: HouseholdEventKind,
    event: {
      readonly vaultId: SQL;
      readonly accountId: string;
      readonly keyVersion: number;
      readonly id: string;
      readonly content: string;
      readonly now: number;
    },
    when: SQL,
  ) =>
    db
      .insert(householdEvents)
      .select(
        sql`SELECT ${event.vaultId}, ${event.now}, ${event.id}, ${kind}, ${event.accountId}, ${event.keyVersion}, ${event.content} WHERE ${when}`,
      );

  return {
    async remove(vault, removal, proven) {
      const { keyVersion, nextKeyVersion, keyWrap, name, notes, roster } = removal;
      const { session, now } = proven;
      const { accountId } = session;
      const [vaultId, me] = [sql`${vault}`, sql`${accountId}`];
      const kept = sql`json_each(${JSON.stringify(
        removal.members.map(({ accountId: id, memberName }) => ({ id, ...memberName })),
      )})`;
      const names = sql`json_each(${JSON.stringify([
        ...removal.members.map(({ accountId: id, memberName }) => ({ id, ...memberName })),
        { id: accountId, ...removal.memberName },
      ])})`;
      const removed = sql`json_each(${JSON.stringify(
        removal.removed.map(({ accountId: id, event }) => ({
          id,
          event: event.id,
          content: event.content,
        })),
      )})`;
      const leaving = sql`SELECT gone.value ->> 'id' FROM ${removed} AS gone`;
      const others = sql`SELECT other.account_id FROM household_members AS other WHERE other.vault_id = ${vaultId} AND other.ended_at IS NULL AND other.account_id <> ${accountId}`;
      const named = sql`(SELECT keeper.value ->> 'id' AS id FROM ${kept} AS keeper UNION ALL ${leaving})`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['not-found', memberOf(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'remove')],
        // 暗号文は毎回違うので、いまの版の包みが同じなら、同じ要求で入れ替わった
        [
          'done',
          sql`${access.keyVersionOf(vaultId)} <> ${nextKeyVersion} OR ${access.keyWrapOf('shared', me, vaultId)} IS NOT ${keyWrap}`,
        ],
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        [
          'household-changed',
          sql`${latestOf(sql`${keyVersion}`, vaultId)} + 1 = ${nextKeyVersion}`,
        ],
        // 新しい鍵を渡す相手と、いまの人の並びが同じ
        [
          'household-changed',
          sql`NOT EXISTS (${others} AND other.account_id NOT IN ${named}) AND NOT EXISTS (SELECT 1 FROM ${named} AS listed WHERE listed.id NOT IN (${others}))`,
        ],
        // 理由のない入れ替えを繰り返して、数えていない行を書かせない
        [
          'household-changed',
          sql`EXISTS (${leaving}) OR ${hostIs(vaultId, sql`(host.rotation_due = 1 OR host.check_due = 1)`)}`,
        ],
        [
          'household-changed',
          sql`${hostIs(vaultId, sql`max(host.name_version, host.version_floor) + 1 = ${name.version}`)} AND ${versionBefore('notes_version', vaultId, me)} + 1 = ${notes.version} AND NOT EXISTS (SELECT 1 FROM ${names} AS tag WHERE tag.value ->> 'version' <> ${versionBefore('name_version', vaultId, sql`tag.value ->> 'id'`)} + 1) AND ${rosterFollows(vaultId, roster)}`,
        ],
      ]);
      const { begin, begun, finish } = access.rotateKey(
        d1,
        {
          vaultId,
          ownerId: accountId,
          keyVersion,
          nextKeyVersion,
          keyWrap,
          previousKey: removal.previousKey,
          members: JSON.stringify(
            removal.members.map(({ accountId: id, keyWrap: wrap }) => ({
              accountId: id,
              keyWrap: wrap,
            })),
          ),
          createdAt: now,
        },
        sql`${outcome} IS NULL`,
      );
      const here = eq(householdMembers.vaultId, vault);
      const tag = (column: 'content' | 'version') =>
        sql`(SELECT tag.value ->> ${sql.raw(`'${column}'`)} FROM ${names} AS tag WHERE tag.value ->> 'id' = ${householdMembers.accountId})`;
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        begin,
        ...access.moveOwnership(
          d1,
          sql`SELECT ${vaultId} AS vault_id, gone.value ->> 'id' AS from_id, ${accountId} AS to_id FROM ${removed} AS gone WHERE ${begun}`,
        ),
        db
          .update(householdMembers)
          .set({ endedAt: now, endedBy: 'removed' })
          .where(and(here, sql`${householdMembers.accountId} IN (${leaving})`, begun)),
        db
          .update(householdMembers)
          .set({
            name: tag('content'),
            nameKeyVersion: nextKeyVersion,
            nameVersion: tag('version'),
          })
          .where(
            and(
              here,
              sql`${householdMembers.accountId} IN (SELECT tag.value ->> 'id' FROM ${names} AS tag)`,
              begun,
            ),
          ),
        db
          .update(householdMembers)
          .set({ notes: notes.content, notesVersion: notes.version })
          .where(and(here, eq(householdMembers.accountId, accountId), begun)),
        db
          .update(households)
          .set({
            name: name.content,
            nameKeyVersion: nextKeyVersion,
            nameVersion: name.version,
            rotationDue: false,
            checkDue: false,
            ...NO_HANDOVER,
            // 前の版の鍵の名簿では、引き継げない
            ...(roster ? rosterValues(roster, nextKeyVersion) : NO_SUCCESSOR),
          })
          .where(and(eq(households.vaultId, vault), begun)),
        db.delete(householdInvites).where(and(eq(householdInvites.vaultId, vault), begun)),
        db
          .delete(householdDirectInvites)
          .where(and(eq(householdDirectInvites.vaultId, vault), begun)),
        dropMessages(d1, { accountIds: leaving, vaultId: vault }, begun),
        db
          .insert(householdEvents)
          .select(
            sql`SELECT ${vaultId}, ${now}, gone.value ->> 'event', 'removed', gone.value ->> 'id', ${nextKeyVersion}, gone.value ->> 'content' FROM ${removed} AS gone WHERE ${begun}`,
          ),
        ...finish,
      ]);
      return toOutcome(decided);
    },

    async leave(session, vault, event, now) {
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const mine = (condition: SQL) =>
        sql`EXISTS (SELECT 1 FROM household_members AS mine WHERE mine.vault_id = ${vaultId} AND mine.account_id = ${accountId} AND ${condition})`;
      const outcome = firstUnmet<Outcome>([
        ...standing(access, session, now),
        ['done', sql`NOT ${mine(sql`mine.ended_by = 'left'`)}`],
        ['not-found', joinedTo(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'leave')],
        [
          'vault-key-changed',
          event ? sql`${access.keyVersionOf(vaultId)} = ${event.keyVersion}` : sql`1`,
        ],
      ]);
      // 最後の文まで、`outcome` は変わらない
      const allowed = sql`${outcome} IS NULL`;
      const me = sql`SELECT ${accountId}`;
      const heir = heirOf(vaultId, me);
      const last = sql`SELECT ${vaultId} WHERE ${allowed} AND ${heir} IS NULL`;
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        ...access.moveOwnership(
          d1,
          sql`SELECT ${vaultId} AS vault_id, ${accountId} AS from_id, ${heir} AS to_id WHERE ${allowed} AND ${heir} IS NOT NULL`,
        ),
        access.releaseRecords(d1, last),
        access.removeHouseholdWraps(
          d1,
          { accountIds: me, tokenIds: access.tokensOf(me), vaultId },
          allowed,
        ),
        ...(event ? [addEvent('left', { ...event, vaultId, accountId, now }, allowed)] : []),
        db
          .update(households)
          .set({
            rotationDue: true,
            endedAt: sql`CASE WHEN ${heir} IS NULL THEN ${now} END`,
            ...NO_HANDOVER,
            ...withoutSuccessor(me),
          })
          .where(and(eq(households.vaultId, vault), allowed)),
        dropMessages(d1, { accountIds: me, vaultId: vault }, allowed),
        // 鍵の版の条件も、保管庫と一緒に消える。続く文は、終わった保管庫かどうかを見る
        access.deleteHouseholdVaults(d1, last),
        db
          .update(householdMembers)
          .set({ endedAt: now, endedBy: 'left' })
          .where(
            and(
              eq(householdMembers.vaultId, vault),
              eq(householdMembers.accountId, accountId),
              isNull(householdMembers.endedAt),
              sql`(${allowed} OR ${hostIs(vaultId, sql`host.ended_at IS NOT NULL`)})`,
            ),
          ),
      ]);
      return toOutcome(decided);
    },

    async changeRole(session, vault, memberId, change, now) {
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const { role, event } = change;
      const target = (condition: SQL) =>
        sql`EXISTS (SELECT 1 FROM household_members AS target WHERE target.vault_id = ${vaultId} AND target.account_id = ${memberId} AND target.account_id <> ${accountId} AND target.ended_at IS NULL AND ${condition})`;
      const checks: Parameters<typeof firstUnmet<Outcome>>[0] = [
        ...(change.role === 'edit'
          ? proof(access, { session, now, authKeyHash: change.authKeyHash })
          : standing(access, session, now)),
        ['not-found', memberOf(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'change-role')],
        ['not-found', target(sql`1`)],
        ['done', target(sql`target.role <> ${role}`)],
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${event.keyVersion}`],
      ];
      const write = (when: SQL) =>
        [
          addEvent('role-changed', { ...event, vaultId, accountId: memberId, now }, when),
          db
            .update(householdMembers)
            .set({ role })
            .where(
              and(
                eq(householdMembers.vaultId, vault),
                eq(householdMembers.accountId, memberId),
                when,
              ),
            ),
        ] as const;
      if (role === 'view') {
        const outcome = firstUnmet(checks);
        const [[decided]] = await db.batch([
          db.select({ outcome }).from(ONE_ROW),
          // 「見るだけ」の人は、オーナーを譲り受けられない
          dropHandover(
            d1,
            vault,
            sql`${households.handoverTo} = ${memberId} AND ${outcome} IS NULL`,
          ),
          lowered(d1, vault, memberId, sql`${outcome} IS NULL`),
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
    },

    async rename(session, vault, { keyVersion, name }, now) {
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const outcome = firstUnmet<Outcome>([
        ...standing(access, session, now),
        ['not-found', memberOf(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'rename')],
        ['done', hostIs(vaultId, sql`host.name <> ${name.content}`)],
        // 前の鍵の名前を、入れ替えた後に入れさせない
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        [
          'household-changed',
          hostIs(vaultId, sql`max(host.name_version, host.version_floor) + 1 = ${name.version}`),
        ],
        ['daily-limit', withinLimit(WEIGHTS.change, weightPerDay, now)],
      ]);
      const { decide, count, counted } = countOperation(d1, WEIGHTS.change, now, outcome);
      const [[decided]] = await db.batch([
        decide,
        count,
        db
          .update(households)
          .set({ name: name.content, nameKeyVersion: keyVersion, nameVersion: name.version })
          .where(and(eq(households.vaultId, vault), counted)),
      ]);
      return toOutcome(decided);
    },

    async renameSelf(session, vault, { keyVersion, name }, now) {
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const outcome = firstUnmet<Outcome>([
        ...standing(access, session, now),
        ['not-found', memberOf(accountId, vaultId)],
        [
          'done',
          sql`EXISTS (SELECT 1 FROM household_members AS mine WHERE mine.vault_id = ${vaultId} AND mine.account_id = ${accountId} AND mine.name <> ${name.content})`,
        ],
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        [
          'household-changed',
          sql`${versionBefore('name_version', vaultId, sql`${accountId}`)} + 1 = ${name.version}`,
        ],
        ['daily-limit', withinLimit(WEIGHTS.change, weightPerDay, now)],
      ]);
      const { decide, count, counted } = countOperation(d1, WEIGHTS.change, now, outcome);
      const [[decided]] = await db.batch([
        decide,
        count,
        db
          .update(householdMembers)
          .set({ name: name.content, nameKeyVersion: keyVersion, nameVersion: name.version })
          .where(
            and(
              eq(householdMembers.vaultId, vault),
              eq(householdMembers.accountId, accountId),
              counted,
            ),
          ),
      ]);
      return toOutcome(decided);
    },

    async disband(vault, proven) {
      const { session, now } = proven;
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        [
          'done',
          sql`NOT ${hostIs(vaultId, sql`host.manager_id = ${accountId} AND host.ended_at IS NOT NULL`)}`,
        ],
        ['not-found', joinedTo(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'disband')],
        ['household-has-members', sql`${heirOf(vaultId, sql`SELECT ${accountId}`)} IS NULL`],
        ['household-not-empty', sql`NOT ${access.hasLiveProducts(vaultId)}`],
      ] satisfies readonly (readonly [Refusal | 'done', SQL])[]);
      const allowed = sql`${outcome} IS NULL`;
      const gone = sql`SELECT ${vaultId} WHERE ${allowed}`;
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        access.releaseRecords(d1, gone),
        access.deleteHouseholdVaults(d1, gone),
        db
          .update(households)
          .set({ endedAt: now })
          .where(and(eq(households.vaultId, vault), allowed)),
        // ここからは `done` になる。まだ終わっていない行があるのは、いま終わらせたときだけ
        db
          .update(householdMembers)
          .set({ endedAt: now, endedBy: 'disbanded' })
          .where(
            and(
              eq(householdMembers.vaultId, vault),
              isNull(householdMembers.endedAt),
              hostIs(vaultId, sql`host.ended_at IS NOT NULL`),
            ),
          ),
      ]);
      return toOutcome(decided);
    },
  };
}
