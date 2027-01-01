import { MAX_OWNED_HOUSEHOLDS, TAKEOVER } from '@torisetsu/domain/household';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { Notice } from '../../identity/index.ts';
import type { Outcome, TakeoverOutcome, TakeoverStore } from '../application/ports.ts';
import {
  countOperation,
  firstUnmet,
  type HouseholdAccess,
  type HouseholdSettings,
  hostIs,
  latestOf,
  memberOf,
  ONE_ROW,
  ownedBy,
  permitted,
  proof,
  toOutcome,
  WEIGHTS,
  withinLimit,
} from './conditions.ts';
import { canReceive, listOf, reachesAll, replaceManager } from './handovers.ts';
import { rosterFollows, rosterValues } from './roster.ts';
import { householdEvents, householdHandovers, households } from './schema.ts';
import { alive } from './takeovers.ts';

/**
 * オーナーの引き継ぎ (docs/takeover.md)。だれを選んだかを本当に決めるのは、オーナーの印のある名簿で、
 * 受け取る端末が確かめる。ここでは、選ばれた人・日数・人の並びを確かめる
 */
export function takeoverStore(
  d1: D1Database,
  access: HouseholdAccess,
  { weightPerDay }: HouseholdSettings,
): TakeoverStore {
  const db = drizzle(d1);

  /**
   * いまの代と、いまの版の鍵の名簿があり、そこにも同じ人が書いてある。1 つ前のコードに戻していた間に
   * 名簿が書き直されると、`successor_id` だけが残る
   */
  const rosterIsCurrent = (vaultId: SQL) =>
    hostIs(
      vaultId,
      sql`host.roster ->> 'term' = host.term AND host.roster ->> 'keyVersion' = ${access.keyVersionOf(vaultId)} AND host.roster ->> 'successor' = host.successor_id`,
    );

  /** 変える前のオーナー。アカウントがもうなければ null */
  const selectManager = (vaultId: string) =>
    db
      .select({ managerId: households.managerId })
      .from(households)
      .where(eq(households.vaultId, vaultId));

  const toResult = (
    decided: { readonly outcome: string | null } | undefined,
    managerId: string | null | undefined,
    notice: Omit<Notice, 'accountId'>,
  ): TakeoverOutcome => {
    const outcome = toOutcome(decided);
    // 送り直しなら、知らせはもう書いてある
    const isWritten = decided?.outcome === null;
    return isWritten && managerId
      ? { outcome, notice: { ...notice, accountId: managerId } }
      : { outcome };
  };

  return {
    async choose(vault, { keyVersion, roster }, proven) {
      const { session, now } = proven;
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const { successor } = roster;
      const checks: Parameters<typeof firstUnmet<Outcome>>[0] = [
        ...proof(access, proven),
        ['not-found', memberOf(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'choose-successor')],
        // 暗号文は毎回違うので、名簿が同じなら、同じ要求で書いた
        ['done', hostIs(vaultId, sql`host.roster ->> 'content' IS NOT ${roster.content}`)],
      ];
      const follows = [
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        ['household-changed', rosterFollows(vaultId, roster)],
      ] as const;
      const write = (when: SQL) =>
        db
          .update(households)
          .set(rosterValues(roster, keyVersion))
          .where(and(eq(households.vaultId, vault), when));
      if (successor === undefined) {
        const outcome = firstUnmet<Outcome>([
          ...checks,
          // 権限を下げて選んだことが消えた後も、名簿には残っている
          [
            'done',
            hostIs(
              vaultId,
              sql`(host.successor_id IS NOT NULL OR host.roster ->> 'successor' IS NOT NULL)`,
            ),
          ],
          ...follows,
        ]);
        const [[decided]] = await db.batch([
          db.select({ outcome }).from(ONE_ROW),
          write(sql`${outcome} IS NULL`),
        ]);
        return toOutcome(decided);
      }
      const outcome = firstUnmet<Outcome>([
        ...checks,
        ...follows,
        ['household-changed', canReceive(access, vaultId, successor)],
        ['daily-limit', withinLimit(WEIGHTS.chooseSuccessor, weightPerDay, now)],
      ]);
      const { decide, count, counted } = countOperation(d1, WEIGHTS.chooseSuccessor, now, outcome);
      const [[decided]] = await db.batch([decide, count, write(counted)]);
      return toOutcome(decided);
    },

    async request(vault, { id, event }, proven) {
      const { session, now } = proven;
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        // 確かめ直しを待つ間も、メンバーとして扱わない
        ['not-found', memberOf(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'take-over')],
        ['not-allowed', hostIs(vaultId, sql`host.successor_id = ${accountId}`)],
        ['done', hostIs(vaultId, sql`host.takeover_id IS NOT ${id}`)],
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${event.keyVersion}`],
        ['household-changed', rosterIsCurrent(vaultId)],
        // 続けて申し出て、オーナーに何通も送らせない
        [
          'household-changed',
          sql`EXISTS (SELECT 1 FROM ${households} WHERE ${households.vaultId} = ${vaultId} AND NOT ${alive(now)} AND coalesce(${households.takeoverAt}, 0) <= ${now - TAKEOVER.interval})`,
        ],
        ['too-many-owned', sql`${ownedBy(accountId)} < ${MAX_OWNED_HOUSEHOLDS}`],
        ['daily-limit', withinLimit(WEIGHTS.takeOver, weightPerDay, now)],
      ]);
      const { decide, count, counted } = countOperation(d1, WEIGHTS.takeOver, now, outcome);
      // 送れたときに、どの申し出の知らせかが分かるように、ID を同じにする
      const notice = {
        id,
        kind: 'takeover-requested',
        createdAt: now,
        expiresAt: now + TAKEOVER.noticeWithin,
      } as const;
      const [[decided], , [host]] = await db.batch([
        decide,
        count,
        selectManager(vault),
        db
          .update(households)
          .set({
            takeoverId: id,
            takeoverAt: now,
            // オーナーのアカウントがもうなければ、知らせる相手がいないので、すぐに数え始める
            takeoverReadyAt: sql`CASE WHEN ${households.managerId} IS NULL THEN ${now + TAKEOVER.waitWithoutOwner} END`,
          })
          .where(and(eq(households.vaultId, vault), counted)),
        db
          .insert(householdEvents)
          .select(
            sql`SELECT ${vaultId}, ${now}, ${event.id}, 'takeover-requested', ${accountId}, ${event.keyVersion}, ${event.content} WHERE ${counted}`,
          ),
        access.addNotice(d1, notice, managerOf(vaultId), counted),
      ]);
      return toResult(decided, host?.managerId, notice);
    },

    async complete(vault, { id, keyVersion, term, messages, event }, proven) {
      const { session, now } = proven;
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const own = messages.find((message) => message.accountId === accountId)?.content ?? '';
      const listed = listOf(messages);
      const told = sql`EXISTS (SELECT 1 FROM household_handovers AS told WHERE told.vault_id = ${vaultId} AND told.account_id = ${accountId} AND told.term = ${term} AND told.request_id = ${id} AND told.content = ${own})`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['not-found', memberOf(accountId, vaultId)],
        // 替わった後は、オーナーになっている
        ['done', sql`NOT ${told}`],
        ['not-allowed', permitted(accountId, vaultId, 'take-over')],
        [
          'not-found',
          hostIs(
            vaultId,
            sql`host.successor_id = ${accountId} AND host.takeover_id = ${id} AND host.takeover_ready_at <= ${now} AND host.takeover_ready_at > ${now - TAKEOVER.lifetime}`,
          ),
        ],
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        ['household-changed', rosterIsCurrent(vaultId)],
        ['too-many-owned', sql`${ownedBy(accountId)} < ${MAX_OWNED_HOUSEHOLDS}`],
        ['household-changed', reachesAll(vaultId, listed)],
        // 名簿に印のない人は、新しいオーナーを確かめられない
        [
          'household-changed',
          hostIs(
            vaultId,
            sql`NOT EXISTS (SELECT 1 FROM ${listed} AS message WHERE host.roster -> 'seals' ->> (message.value ->> 'id') IS NULL)`,
          ),
        ],
        [
          'household-changed',
          sql`${latestOf(sql`(SELECT host.term FROM households AS host WHERE host.vault_id = ${vaultId})`, vaultId)} + 1 = ${term}`,
        ],
      ]);
      // 伝言を書くと `outcome` は `done` に変わる。続く文は、伝言があるのに、代がまだ進んでいないことを見る
      const begun = sql`${told} AND ${hostIs(vaultId, sql`host.takeover_id = ${id} AND host.term < ${term}`)}`;
      const recipient = sql`message.value ->> 'id'`;
      const wrapOf = (kind: 'shared' | 'member') => access.keyWrapOf(kind, recipient, vaultId);
      const notice = {
        id: crypto.randomUUID(),
        kind: 'taken-over',
        createdAt: now,
        expiresAt: now + TAKEOVER.noticeWithin,
      } as const;
      const [[decided], [host]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        selectManager(vault),
        // すぐ後に名簿と鍵を替えても、後から開いた端末が確かめられるように、いまのものを写す
        db
          .insert(householdHandovers)
          .select(
            sql`SELECT ${vaultId}, ${recipient}, ${term}, ${id}, ${accountId}, ${keyVersion}, message.value ->> 'content', json_object('version', host.roster_version, 'term', host.roster ->> 'term', 'keyVersion', host.roster ->> 'keyVersion', 'content', host.roster ->> 'content', 'seal', host.roster -> 'seals' ->> (${recipient})), CASE WHEN ${wrapOf('shared')} IS NOT NULL THEN json_object('kind', 'shared', 'wrap', ${wrapOf('shared')}) WHEN ${wrapOf('member')} IS NOT NULL THEN json_object('kind', 'member', 'wrap', ${wrapOf('member')}) END FROM ${listed} AS message JOIN households AS host ON host.vault_id = ${vaultId} WHERE ${outcome} IS NULL`,
          ),
        db
          .insert(householdEvents)
          .select(
            sql`SELECT ${vaultId}, ${now}, ${event.id}, 'taken-over', ${accountId}, ${keyVersion}, ${event.content} WHERE ${begun}`,
          ),
        access.addNotice(d1, notice, managerOf(vaultId), begun),
        ...replaceManager(d1, { vaultId: vault, heir: accountId, term }, begun),
      ]);
      return toResult(decided, host?.managerId, notice);
    },
  };
}

const managerOf = (vaultId: SQL): SQL =>
  sql`(SELECT host.manager_id FROM households AS host WHERE host.vault_id = ${vaultId})`;
