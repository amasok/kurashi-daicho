import { HOUSEHOLD_INVITE_LIFETIME, MAX_OWNED_HOUSEHOLDS } from '@torisetsu/domain/household';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { HandoverStore, Outcome } from '../application/ports.ts';
import {
  checked,
  countOperation,
  firstUnmet,
  type HouseholdAccess,
  type HouseholdSettings,
  joinedTo,
  latestOf,
  memberOf,
  ONE_ROW,
  ownedBy,
  permitted,
  proof,
  standing,
  toOutcome,
  WEIGHTS,
  withinLimit,
} from './conditions.ts';
import { NO_HANDOVER } from './handovers.ts';
import {
  householdDirectInvites,
  householdEvents,
  householdHandovers,
  householdInvites,
  householdMembers,
  households,
} from './schema.ts';

/** オーナーを譲る (docs/stage-5.md の「オーナーを譲る」)。替えるまでは、頼みの列のほかに何も書かない */
export function handoverStore(
  d1: D1Database,
  access: HouseholdAccess,
  { weightPerDay }: HouseholdSettings,
): HandoverStore {
  const db = drizzle(d1);

  const hostIs = (vaultId: SQL, condition: SQL) =>
    sql`EXISTS (SELECT 1 FROM households AS host WHERE host.vault_id = ${vaultId} AND ${condition})`;

  /** いまも編集できるメンバーで、アカウントが使える。どれが違うのかは、オーナーに伝えない */
  const canReceive = (vaultId: SQL, accountId: string) =>
    sql`EXISTS (SELECT 1 FROM household_members AS heir WHERE heir.vault_id = ${vaultId} AND heir.account_id = ${accountId} AND heir.role = 'edit' AND heir.ended_at IS NULL) AND ${access.accountAttached(sql`${accountId}`)}`;

  return {
    async request(session, vault, { id, accountId: heir }, now) {
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const outcome = firstUnmet<Outcome>([
        ...standing(access, session, now),
        ['not-found', memberOf(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'hand-over')],
        [
          'done',
          sql`NOT ${hostIs(vaultId, sql`host.handover_id = ${id} AND host.handover_to = ${heir}`)}`,
        ],
        ['household-changed', checked(vaultId)],
        [
          'household-changed',
          hostIs(vaultId, sql`(host.handover_id IS NULL OR host.handover_expires_at <= ${now})`),
        ],
        ['household-changed', sql`${heir} <> ${accountId} AND ${canReceive(vaultId, heir)}`],
        ['daily-limit', withinLimit(WEIGHTS.handOver, weightPerDay, now)],
      ]);
      const { decide, count, counted } = countOperation(d1, WEIGHTS.handOver, now, outcome);
      const [[decided]] = await db.batch([
        decide,
        count,
        db
          .update(households)
          .set({
            handoverId: id,
            handoverTo: heir,
            handoverExpiresAt: now + HOUSEHOLD_INVITE_LIFETIME,
            handoverAcceptedAt: null,
          })
          .where(and(eq(households.vaultId, vault), counted)),
      ]);
      return toOutcome(decided);
    },

    async cancel(session, vault, id, now) {
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const outcome = firstUnmet<Outcome>([
        ...standing(access, session, now),
        ['not-found', joinedTo(accountId, vaultId)],
        [
          'not-found',
          hostIs(
            vaultId,
            sql`host.handover_id = ${id} AND ${accountId} IN (host.manager_id, host.handover_to)`,
          ),
        ],
      ]);
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .update(households)
          .set(NO_HANDOVER)
          .where(and(eq(households.vaultId, vault), sql`${outcome} IS NULL`)),
      ]);
      return toOutcome(decided);
    },

    async accept(vault, id, proven) {
      const { session, now } = proven;
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const asked = (condition: SQL) =>
        hostIs(
          vaultId,
          sql`host.handover_id = ${id} AND host.handover_to = ${accountId} AND host.handover_expires_at > ${now} AND ${condition}`,
        );
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['not-found', memberOf(accountId, vaultId)],
        ['not-found', asked(sql`1`)],
        ['done', asked(sql`host.handover_accepted_at IS NULL`)],
        ['not-allowed', permitted(accountId, vaultId, 'answer-handover')],
        ['too-many-owned', sql`${ownedBy(accountId)} < ${MAX_OWNED_HOUSEHOLDS}`],
      ]);
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .update(households)
          .set({ handoverAcceptedAt: now })
          .where(and(eq(households.vaultId, vault), sql`${outcome} IS NULL`)),
      ]);
      return toOutcome(decided);
    },

    async complete(vault, { id, accountId: heir, keyVersion, term, messages, event }, proven) {
      const { session, now } = proven;
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const own = messages.find((message) => message.accountId === accountId)?.content ?? '';
      const listed = sql`json_each(${JSON.stringify(
        messages.map((message) => ({ id: message.accountId, content: message.content })),
      )})`;
      const present = sql`SELECT member.account_id FROM household_members AS member WHERE member.vault_id = ${vaultId} AND member.ended_at IS NULL`;
      // 暗号文は毎回違うので、自分への伝言が同じなら、同じ要求で書いた
      const told = sql`EXISTS (SELECT 1 FROM household_handovers AS told WHERE told.vault_id = ${vaultId} AND told.account_id = ${accountId} AND told.term = ${term} AND told.request_id = ${id} AND told.content = ${own})`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['not-found', memberOf(accountId, vaultId)],
        ['done', sql`NOT ${told}`],
        ['not-allowed', permitted(accountId, vaultId, 'hand-over')],
        [
          'not-found',
          hostIs(
            vaultId,
            sql`host.handover_id = ${id} AND host.handover_to = ${heir} AND host.handover_expires_at > ${now} AND host.handover_accepted_at IS NOT NULL`,
          ),
        ],
        ['household-changed', checked(vaultId)],
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        // 引き受けた後に、ほかの保管庫のオーナーになっていることもある
        [
          'household-changed',
          sql`${canReceive(vaultId, heir)} AND ${ownedBy(heir)} < ${MAX_OWNED_HOUSEHOLDS}`,
        ],
        [
          'household-changed',
          sql`NOT EXISTS (${present} AND member.account_id NOT IN (SELECT message.value ->> 'id' FROM ${listed} AS message)) AND NOT EXISTS (SELECT 1 FROM ${listed} AS message WHERE message.value ->> 'id' NOT IN (${present}))`,
        ],
        [
          'household-changed',
          sql`${latestOf(sql`(SELECT host.term FROM households AS host WHERE host.vault_id = ${vaultId})`, vaultId)} + 1 = ${term}`,
        ],
      ]);
      // 伝言を書くと `outcome` は `done` に変わる。続く文は、伝言があるのに、代がまだ進んでいないことを見る
      const begun = sql`${told} AND ${hostIs(vaultId, sql`host.manager_id = ${accountId} AND host.term < ${term}`)}`;
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .insert(householdHandovers)
          .select(
            sql`SELECT ${vaultId}, message.value ->> 'id', ${term}, ${id}, ${accountId}, ${keyVersion}, message.value ->> 'content' FROM ${listed} AS message WHERE ${outcome} IS NULL`,
          ),
        // 中身は前のオーナーの公開鍵で、秘密も前のオーナーしか開けない
        db.delete(householdInvites).where(and(eq(householdInvites.vaultId, vault), begun)),
        db
          .delete(householdDirectInvites)
          .where(and(eq(householdDirectInvites.vaultId, vault), begun)),
        db
          .insert(householdEvents)
          .select(
            sql`SELECT ${vaultId}, ${now}, ${event.id}, 'handed-over', ${heir}, ${keyVersion}, ${event.content} WHERE ${begun}`,
          ),
        // オーナーの行では見なかった値。前にメンバーだったときの「可」が、残っていることがある
        db
          .update(householdMembers)
          .set({ agentAllowed: false })
          .where(
            and(
              eq(householdMembers.vaultId, vault),
              eq(householdMembers.accountId, accountId),
              eq(householdMembers.agentAllowed, true),
              begun,
            ),
          ),
        db
          .update(households)
          .set({ managerId: heir, term, ...NO_HANDOVER })
          .where(and(eq(households.vaultId, vault), begun)),
      ]);
      return toOutcome(decided);
    },
  };
}
