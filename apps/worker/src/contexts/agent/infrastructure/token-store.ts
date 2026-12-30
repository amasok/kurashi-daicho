import { AGENT_TOKEN_LIFETIME, agentPauseOf, MAX_AGENT_TOKENS } from '@torisetsu/domain/agent';
import { and, desc, eq, gt, isNull, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import type { KeyChange, OpenSession } from '../../identity/index.ts';
import type { AgentTokenStore, CreateRefusal, NewAgentToken } from '../application/ports.ts';
import { agentTokens } from './schema.ts';
import { oldestBlock } from './use-store.ts';

const DAY = 24 * 60 * 60_000;
const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

interface HeldWrap {
  readonly tokenId: string;
  readonly vaultId: string;
  readonly keyVersion: number;
  readonly keyWrap: string;
  readonly createdAt: number;
}

/**
 * identity と vault の表に書く文と、その条件。それぞれのコンテキストが組み立て、app/ が渡す。
 * どれも書く文に入れて、確かめた後の割り込みも断る。
 */
export interface AgentAccess {
  readonly sessionOpen: (session: OpenSession, now: number) => SQL;
  readonly sessionWritable: (session: OpenSession, now: number) => SQL;
  readonly authKeyMatches: (change: KeyChange) => SQL;
  /** 知らせを条件付きで書く文と、書けたかの条件 */
  readonly keyChange: (
    db: DrizzleD1Database,
    change: KeyChange,
    when: SQL,
  ) => { readonly record: BatchItem<'sqlite'>; readonly recorded: SQL };
  /** トークンの元になる保管庫は、自分だけのものに限る */
  readonly personalVaultOpenable: (
    accountId: string | SQL,
    vaultId: string | SQL,
    keyVersion?: number | SQL,
  ) => SQL;
  readonly addAgentWrap: (d1: D1Database, wrap: HeldWrap, when: SQL) => BatchItem<'sqlite'>;
  readonly agentWrapHeld: (wrap: HeldWrap) => SQL;
  /** 選んだどれもが、その人がいま開ける共有の保管庫か。`current` は、鍵の版が同じことも確かめる */
  readonly sharedVaultsOpenable: (
    accountId: string,
    wraps: NewAgentToken['shared'],
    options: { readonly current: boolean },
  ) => SQL;
  readonly addSharedAgentWraps: (
    d1: D1Database,
    held: {
      readonly tokenId: string;
      readonly wraps: NewAgentToken['shared'];
      readonly createdAt: number;
    },
    when: SQL,
  ) => BatchItem<'sqlite'>;
  readonly sharedAgentWrapsHeld: (tokenId: string, wraps: NewAgentToken['shared']) => SQL;
  /** トークンに包みのある、共有の保管庫の `vault_id` を選ぶ問い合わせ */
  readonly sharedVaultsHeldBy: (tokenId: SQL) => SQL;
  readonly removeAgentWraps: (d1: D1Database, tokenIds: SQL) => BatchItem<'sqlite'>;
}

/** @param createsPerDay アプリ全体で、1 日 (UTC) に作れる数。知らせのメールの枠から決める */
export function agentTokenStore(
  d1: D1Database,
  access: AgentAccess,
  createsPerDay: number,
): AgentTokenStore {
  const db = drizzle(d1);
  return {
    async list(accountId, now) {
      const tokens = await db
        .select({
          id: agentTokens.id,
          name: agentTokens.name,
          vaultId: agentTokens.vaultId,
          keyVersion: agentTokens.keyVersion,
          canAdd: agentTokens.canAdd,
          canDelete: agentTokens.canDelete,
          createdAt: agentTokens.createdAt,
          expiresAt: agentTokens.expiresAt,
          lastUsedOn: agentTokens.lastUsedDay,
          pausedAt: agentTokens.pausedAt,
          idleDays: agentTokens.idleDays,
          assetScope: agentTokens.assetScope,
          resumedAt: agentTokens.resumedAt,
          triedDay: agentTokens.triedDay,
          isOutdated:
            sql`NOT ${access.personalVaultOpenable(accountId, sql`${agentTokens.vaultId}`, sql`${agentTokens.keyVersion}`)}`.mapWith(
              Boolean,
            ),
          countries: agentTokens.countries,
          anywhere: agentTokens.anyCountry,
          blocked: sql<string>`(SELECT json_group_array(json_object('country', held.country, 'at', held.blocked_at)) FROM (SELECT block.country, block.blocked_at FROM agent_blocks AS block WHERE block.token_id = ${agentTokens.id} AND block.blocked_at > ${oldestBlock(now)} ORDER BY block.blocked_at DESC) AS held)`,
          sharedVaultIds: sql<string>`(SELECT json_group_array(chosen.vault_id) FROM (${access.sharedVaultsHeldBy(sql`${agentTokens.id}`)}) AS chosen)`,
        })
        .from(agentTokens)
        .where(usable(accountId, now))
        .orderBy(desc(agentTokens.createdAt), agentTokens.id);
      return tokens.map(
        ({ sharedVaultIds, countries, anywhere, blocked, pausedAt, idleDays, ...found }) => {
          const { resumedAt, triedDay, isOutdated, ...token } = found;
          const pause = agentPauseOf({ ...token, pausedAt, idleDays, resumedAt }, now);
          // 前に止まっていた間のことは、いま止まっている間のこととして出さない
          const isTried = pause !== null && triedDay !== null && triedDay >= dayOf(pause.since);
          return {
            ...token,
            sharedVaultIds: JSON.parse(sharedVaultIds) as string[],
            rest: {
              ...{ paused: pause?.by ?? null, idleDays, isOutdated },
              triedOn: isTried ? triedDay : null,
            },
            places: { anywhere, ...placesOf(anywhere, countries, blocked) },
          };
        },
      );
    },

    async create({ keyWrap, shared, idleDays, assetScope, ...token }, change) {
      const { session, now } = change;
      const { accountId } = session;
      const { id, lookup, name, vaultId, keyVersion, canAdd, canDelete } = token;
      const wrap = { tokenId: id, vaultId, keyVersion, keyWrap, createdAt: now };

      const taken = sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${agentTokens.id} = ${id} OR ${agentTokens.lookup} = ${lookup})`;
      const full = sql`(SELECT count(*) FROM ${agentTokens} WHERE ${usable(accountId, now)}) >= ${MAX_AGENT_TOKENS}`;
      const today = Math.floor(now / DAY) * DAY;
      const spent = sql`(SELECT count(*) FROM ${agentTokens} WHERE ${agentTokens.createdAt} >= ${today}) >= ${createsPerDay}`;
      const current = sql`${access.personalVaultOpenable(accountId, vaultId, keyVersion)} AND ${access.sharedVaultsOpenable(accountId, shared, { current: true })}`;
      const { record, recorded } = access.keyChange(
        db,
        change,
        sql`${current} AND NOT ${taken} AND NOT ${full} AND NOT ${spent}`,
      );

      const same = sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${and(
        eq(agentTokens.id, id),
        eq(agentTokens.accountId, accountId),
        eq(agentTokens.lookup, lookup),
        eq(agentTokens.name, name),
        eq(agentTokens.vaultId, vaultId),
        eq(agentTokens.keyVersion, keyVersion),
        eq(agentTokens.canAdd, canAdd),
        eq(agentTokens.canDelete, canDelete),
        sql`${agentTokens.idleDays} IS ${idleDays}`,
        sql`${agentTokens.assetScope} IS ${assetScope}`,
        isNull(agentTokens.stoppedAt),
      )}) AND ${access.agentWrapHeld(wrap)} AND ${access.sharedAgentWrapsHeld(id, shared)}`;
      const refusals: readonly (readonly [CreateRefusal | 'same', SQL])[] = [
        ['unauthenticated', sql`NOT ${access.sessionOpen(session, now)}`],
        ['read-only', sql`NOT ${access.sessionWritable(session, now)}`],
        ['proof-rejected', sql`NOT ${access.authKeyMatches(change)}`],
        ['same', same],
        [
          'not-found',
          sql`NOT ${access.personalVaultOpenable(accountId, vaultId)} OR NOT ${access.sharedVaultsOpenable(accountId, shared, { current: false })}`,
        ],
        ['vault-key-changed', sql`NOT (${current})`],
        ['id-taken', taken],
        ['too-many-tokens', full],
        ['daily-limit', spent],
      ];
      const [, , , , [decided]] = await db.batch([
        record,
        db
          .insert(agentTokens)
          .select(
            sql`SELECT ${id}, ${accountId}, ${lookup}, ${name}, ${vaultId}, ${keyVersion}, ${Number(canAdd)}, ${Number(canDelete)}, ${now}, ${now + AGENT_TOKEN_LIFETIME}, NULL, NULL, 0, 0, 0, NULL, ${idleDays}, NULL, NULL, NULL, 0, NULL, ${assetScope} WHERE ${recorded}`,
          ),
        access.addAgentWrap(d1, wrap, recorded),
        access.addSharedAgentWraps(d1, { tokenId: id, wraps: shared, createdAt: now }, recorded),
        // 書けたか、書けなかったなら理由は何かを、同じ batch の中で見る
        db.select({ reason: firstMet(refusals), written: sql<number>`${recorded}` }).from(ONE_ROW),
      ]);
      if (decided?.written === 1) return 'created';
      if (!decided?.reason) throw new Error('agent token was not written');
      return decided.reason === 'same' ? 'resumed' : decided.reason;
    },

    async stop(session, id, now) {
      const own = and(eq(agentTokens.id, id), eq(agentTokens.accountId, session.accountId));
      const [, , [token]] = await db.batch([
        db
          .update(agentTokens)
          .set({ stoppedAt: now })
          .where(and(own, isNull(agentTokens.stoppedAt), access.sessionOpen(session, now))),
        access.removeAgentWraps(
          d1,
          sql`SELECT id FROM ${agentTokens} WHERE ${own} AND ${agentTokens.stoppedAt} IS NOT NULL`,
        ),
        db.select({ stoppedAt: agentTokens.stoppedAt }).from(agentTokens).where(own),
      ]);
      if (!token) return 'not-found';
      return token.stoppedAt === null ? 'unauthenticated' : 'stopped';
    },
  };
}

/**
 * アカウントのトークンをすべて止める文。「ほかをすべてログアウト」の batch に入れる
 * @param when 同じ batch の、はじめの文が書けたか
 */
export function stopAllAgents(
  d1: D1Database,
  removeAgentWraps: AgentAccess['removeAgentWraps'],
  accountId: string,
  now: number,
  when: SQL,
): BatchItem<'sqlite'>[] {
  const live = and(eq(agentTokens.accountId, accountId), isNull(agentTokens.stoppedAt), when);
  return [
    removeAgentWraps(d1, sql`SELECT id FROM ${agentTokens} WHERE ${live}`),
    drizzle(d1).update(agentTokens).set({ stoppedAt: now }).where(live),
  ];
}

/** ほかのコンテキストの文に入れる、`stopAllAgents` で止めるものがあるかの条件 */
export const agentsConnected = (accountId: string, now: number): SQL =>
  sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${and(eq(agentTokens.accountId, accountId), isNull(agentTokens.stoppedAt), gt(agentTokens.expiresAt, now))})`;

/**
 * 止めたものと期限の切れたものを片付ける文。`ended` の包みを先に消し、`remove` を後に置く。
 *
 * 1 日に作った数を数えるため、行は作ってから 1 日は残す。使った日が終わるまでも残す。すぐ消すと、
 * その日に使った回数が消えて、作り直した人が上限を超えられるため。
 */
export function deleteEndedTokens(
  d1: D1Database,
  now: number,
): { ended: SQL; remove: BatchItem<'sqlite'> } {
  const isEnded = sql`(${agentTokens.stoppedAt} IS NOT NULL OR ${agentTokens.expiresAt} <= ${now})`;
  const today = dayOf(now);
  return {
    ended: sql`SELECT id FROM ${agentTokens} WHERE ${isEnded}`,
    remove: drizzle(d1)
      .delete(agentTokens)
      .where(
        sql`${isEnded} AND ${agentTokens.createdAt} <= ${now - DAY} AND (${agentTokens.lastUsedDay} IS NULL OR ${agentTokens.lastUsedDay} < ${today})`,
      ),
  };
}

/** ほかのコンテキストの文に入れる、アカウントのトークンの ID を選ぶ問い合わせ。止めたものも入る */
export const tokensOf = (accountIds: SQL): SQL =>
  sql`SELECT held.id FROM agent_tokens AS held WHERE held.account_id IN (${accountIds})`;

/** @param blocked 断った国の JSON。後から使えるようにした国は、もう出さない */
function placesOf(anywhere: boolean, countries: string | null, blocked: string) {
  const known = countries === null ? null : countries.split(',').filter(Boolean);
  const all = JSON.parse(blocked) as { country: string; at: number }[];
  return {
    countries: known,
    blocked: anywhere ? [] : all.filter(({ country }) => !known?.includes(country)),
  };
}

const usable = (accountId: string, now: number) =>
  and(
    eq(agentTokens.accountId, accountId),
    isNull(agentTokens.stoppedAt),
    gt(agentTokens.expiresAt, now),
  );

/** 表を読まずに、式の値だけを選ぶとき */
const ONE_ROW = sql`(SELECT 1)`;

/** 上から順に見て、はじめに成り立ったものの名前 */
const firstMet = <Name extends string>(checks: readonly (readonly [Name, SQL])[]) =>
  sql<Name | null>`CASE ${sql.join(
    // 名前はコードの中の決まった文字だけ
    checks.map(([name, condition]) => sql`WHEN (${condition}) THEN ${sql.raw(`'${name}'`)}`),
    sql` `,
  )} END`;
