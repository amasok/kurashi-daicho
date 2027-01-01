import { and, asc, eq, type SQL, sql } from 'drizzle-orm';
import { type DrizzleD1Database, drizzle } from 'drizzle-orm/d1';
import type { Household } from '../application/ports.ts';
import type { HouseholdAccess } from './conditions.ts';
import {
  householdDirectInvites,
  householdHandovers,
  householdInvites,
  householdMembers,
  households,
} from './schema.ts';
import { NO_SUCCESSOR } from './takeovers.ts';

// オーナーを譲る頼みと伝言のうち、ほかの操作の文に入れるもの (docs/stage-5.md の「オーナーを譲る」)

/** 頼みを消す値。人の並びか鍵を替える文に添える */
export const NO_HANDOVER = {
  handoverId: null,
  handoverTo: null,
  handoverExpiresAt: null,
  handoverAcceptedAt: null,
} as const;

/** 作るときの、頼みの列の値 */
export const NO_HANDOVER_VALUES = sql`NULL, NULL, NULL, NULL`;

/** いまも編集できるメンバーで、アカウントが使える。オーナーになれる人。どれが違うのかは、オーナーに伝えない */
export const canReceive = (access: HouseholdAccess, vaultId: SQL, accountId: string): SQL =>
  sql`EXISTS (SELECT 1 FROM household_members AS heir WHERE heir.vault_id = ${vaultId} AND heir.account_id = ${accountId} AND heir.role = 'edit' AND heir.ended_at IS NULL) AND ${access.accountAttached(sql`${accountId}`)}`;

type Messages = readonly { readonly accountId: string; readonly content: string }[];

/** 伝言の並び。`value` の `id` が受け取る人で、`content` が中身 */
export const listOf = (messages: Messages): SQL =>
  sql`json_each(${JSON.stringify(
    messages.map(({ accountId, content }) => ({ id: accountId, content })),
  )})`;

/** 伝言の宛先が、いまのメンバー全員とちょうど同じか */
export const reachesAll = (vaultId: SQL, listed: SQL): SQL => {
  const present = sql`SELECT member.account_id FROM household_members AS member WHERE member.vault_id = ${vaultId} AND member.ended_at IS NULL`;
  return sql`NOT EXISTS (${present} AND member.account_id NOT IN (SELECT message.value ->> 'id' FROM ${listed} AS message)) AND NOT EXISTS (SELECT 1 FROM ${listed} AS message WHERE message.value ->> 'id' NOT IN (${present}))`;
};

/** オーナーを替える文。譲るときも、引き継ぐときも同じ。`begun` の元を書き替えるので、`batch` の最後に置く */
export const replaceManager = (
  d1: D1Database,
  {
    vaultId,
    heir,
    term,
  }: { readonly vaultId: string; readonly heir: string; readonly term: number },
  begun: SQL,
) => {
  const db = drizzle(d1);
  return [
    // 中身は前のオーナーの公開鍵で、秘密も前のオーナーしか開けない
    db.delete(householdInvites).where(and(eq(householdInvites.vaultId, vaultId), begun)),
    db
      .delete(householdDirectInvites)
      .where(and(eq(householdDirectInvites.vaultId, vaultId), begun)),
    // オーナーの行では見なかった値。前にメンバーだったときの「可」が、残っていることがある
    db
      .update(householdMembers)
      .set({ agentAllowed: false })
      .where(
        and(
          eq(householdMembers.vaultId, vaultId),
          sql`${householdMembers.accountId} = (SELECT former.manager_id FROM households AS former WHERE former.vault_id = ${vaultId})`,
          eq(householdMembers.agentAllowed, true),
          begun,
        ),
      ),
    db
      .update(households)
      .set({ managerId: heir, term, ...NO_HANDOVER, ...NO_SUCCESSOR })
      .where(and(eq(households.vaultId, vaultId), begun)),
  ] as const;
};

/** `households` をほかに書かないときに、頼みだけを消す文。頼みがなければ、1 行も書かない */
export const dropHandover = (d1: D1Database, vaultId: string, when: SQL) =>
  drizzle(d1)
    .update(households)
    .set(NO_HANDOVER)
    .where(and(eq(households.vaultId, vaultId), sql`${households.handoverId} IS NOT NULL`, when));

/** もうメンバーでない人への伝言を消す文 */
export const dropMessages = (
  d1: D1Database,
  { accountIds, vaultId }: { readonly accountIds: SQL; readonly vaultId?: string },
  when: SQL,
) =>
  drizzle(d1)
    .delete(householdHandovers)
    .where(
      and(
        vaultId === undefined
          ? // 主キーのはじめの列で絞る
            sql`${householdHandovers.vaultId} IN (SELECT gone.vault_id FROM household_members AS gone WHERE gone.account_id IN (${accountIds}))`
          : eq(householdHandovers.vaultId, vaultId),
        sql`${householdHandovers.accountId} IN (${accountIds})`,
        when,
      ),
    );

/** 生きている頼み。オーナーと、頼まれた人にだけ見せる */
export const selectHandoverRequests = (
  db: DrizzleD1Database,
  accountId: string,
  now: number,
  allowed: SQL,
) =>
  db
    .select({
      vaultId: households.vaultId,
      request: {
        id: sql<string>`${households.handoverId}`,
        accountId: sql<string>`${households.handoverTo}`,
        expiresAt: sql<number>`${households.handoverExpiresAt}`,
        acceptedAt: households.handoverAcceptedAt,
      },
    })
    .from(households)
    .where(
      and(
        sql`${households.vaultId} IN (SELECT mine.vault_id FROM household_members AS mine WHERE mine.account_id = ${accountId} AND mine.ended_at IS NULL)`,
        sql`${households.handoverId} IS NOT NULL AND ${households.handoverExpiresAt} > ${now}`,
        sql`${accountId} IN (${households.managerId}, ${households.handoverTo})`,
        allowed,
      ),
    );

/** 自分への伝言。代の順 */
export const selectHandoverMessages = (db: DrizzleD1Database, accountId: string, allowed: SQL) =>
  db
    .select({
      vaultId: householdHandovers.vaultId,
      message: {
        term: householdHandovers.term,
        managerId: householdHandovers.managerId,
        keyVersion: householdHandovers.keyVersion,
        content: householdHandovers.content,
        roster: householdHandovers.roster,
        keyWrap: householdHandovers.keyWrap,
      },
    })
    .from(householdHandovers)
    .where(
      and(
        sql`${householdHandovers.vaultId} IN (SELECT mine.vault_id FROM household_members AS mine WHERE mine.account_id = ${accountId} AND mine.ended_at IS NULL)`,
        eq(householdHandovers.accountId, accountId),
        allowed,
      ),
    )
    .orderBy(asc(householdHandovers.vaultId), asc(householdHandovers.term));

type Message = Household['handoverMessages'][number];

/** 引き継いだときの名簿と包みは、JSON で置いてある */
export const toMessage = ({
  roster,
  keyWrap,
  ...message
}: Omit<Message, 'takeover'> & {
  readonly roster: string | null;
  readonly keyWrap: string | null;
}): Message => ({
  ...message,
  takeover:
    roster === null
      ? null
      : {
          roster: JSON.parse(roster) as NonNullable<Message['takeover']>['roster'],
          keyWrap: JSON.parse(keyWrap ?? 'null') as Household['keyWrap'],
        },
});
