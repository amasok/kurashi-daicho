import { agentUseDay, isCountry, oldestAgentUseDay } from '@torisetsu/domain/agent';
import { and, desc, eq, gt, gte, isNull, lt, lte, or, type SQL, sql } from 'drizzle-orm';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import type { BatchItem } from 'drizzle-orm/batch';
import { reusable, send } from '../../../shared/statements.ts';
import type { Notice } from '../../identity/index.ts';
import type {
  AgentPlace,
  AgentUse,
  AgentUseCounts,
  AgentUseLog,
  AgentUseStore,
} from '../application/ports.ts';
import { isAway } from './places.ts';
import { isPaused } from './pause.ts';
import { agentBlocks, agentTokens, agentUses } from './schema.ts';

const DAY = 24 * 60 * 60_000;
/** 1 つのトークンで、1 日に分けて残す国とネットワークの数。超えた分は「そのほか」の 1 行にまとめる */
const MAX_PLACES_PER_DAY = 5;
/** 1 つのトークンで、1 日に残す、断った国の数 */
const MAX_BLOCKS_PER_DAY = 3;
/** 断ったことを知らせるメールの間隔 */
const NOTIFY_EVERY = 7 * DAY;

/** identity の表に書く文と、その条件。app/ が渡す */
export type RecordNotice = (
  db: DrizzleD1Database,
  notice: Notice,
  from: SQL,
  allowed: SQL | undefined,
) => { readonly record: BatchItem<'sqlite'>; readonly recorded: SQL };

const noteUse = reusable<
  {
    use: AgentPlace &
      AgentUseCounts & { tokenId: string; day: string; now: number; maxPlaces: number };
  },
  Record<string, never>
>()((db, { use }) => {
  const { tokenId, day, country, asn, network } = use;
  const today = sql`SELECT 1 FROM agent_uses AS used WHERE used.token_id = ${tokenId} AND used.day = ${day}`;
  const here = sql`used.country = ${country} AND used.asn = ${asn}`;
  const known = sql`EXISTS (${today} AND ${here})`;
  const fits = sql`(SELECT count(*) FROM (${today} AND used.country <> '')) < ${use.maxPlaces}`;
  // 残っている 30 日分を読むのは、その日にはじめての場所のときだけ
  const isNew = sql`NOT EXISTS (SELECT 1 FROM agent_uses AS used WHERE used.token_id = ${tokenId} AND ${here})`;
  const placed = sql`SELECT id, CASE WHEN ${known} THEN 2 WHEN ${fits} THEN 1 ELSE 0 END AS place FROM ${agentTokens} WHERE ${eq(agentTokens.id, tokenId)}`;
  return [
    db
      .insert(agentUses)
      .select(
        sql`SELECT id, ${day}, CASE WHEN place > 0 THEN ${country} ELSE '' END, CASE WHEN place > 0 THEN ${asn} ELSE 0 END, CASE WHEN place > 0 THEN ${network} ELSE '' END, CASE WHEN place = 1 THEN ${isNew} ELSE 0 END, ${use.reads}, ${use.writes}, ${use.deletes}, ${use.now} FROM (${placed}) WHERE 1`,
      )
      .onConflictDoUpdate({
        target: [agentUses.tokenId, agentUses.day, agentUses.country, agentUses.asn],
        set: {
          ...added('reads'),
          ...added('writes'),
          ...added('deletes'),
          lastAt: sql`max(${agentUses.lastAt}, excluded.last_at)`,
        },
      }),
  ];
});

/** 使った場所と回数を残す。どの文も、1 回に書くのは 1 行だけ */
export function agentUseLog(
  d1: D1Database,
  { country, asn, network }: AgentPlace,
  recordNotice: RecordNotice,
): AgentUseLog {
  const db = drizzle(d1);
  return {
    async note(tokenId, counts, now) {
      const { reads, writes, deletes } = counts;
      const use = {
        ...{ tokenId, day: agentUseDay(now), country, asn, network },
        ...{ reads, writes, deletes, now, maxPlaces: MAX_PLACES_PER_DAY },
      };
      await send(d1, noteUse({}, { use }));
    },

    async noteBlocked(tokenId, notice, now) {
      const today = Date.parse(new Date(now).toISOString().slice(0, 10));
      const away = and(
        eq(agentTokens.id, tokenId),
        isNull(agentTokens.stoppedAt),
        sql`NOT ${isPaused(now)}`,
        isAway(country, isCountry(country)),
      );
      const isDue = or(
        isNull(agentTokens.blockNotifiedAt),
        lte(agentTokens.blockNotifiedAt, now - NOTIFY_EVERY),
      );
      const { record, recorded } = recordNotice(
        db,
        notice,
        sql`accounts`,
        sql`accounts.id = (SELECT account_id FROM ${agentTokens} WHERE ${and(away, isDue)}) AND accounts.id = ${notice.accountId}`,
      );
      // もう残した国なら、ほかの記録を数えずに済ませる。断られた呼び出しは回数の上限に数えないため
      const held = sql`FROM agent_blocks AS held WHERE held.token_id = ${tokenId} AND held.blocked_at >= ${today}`;
      const isHeld = sql`EXISTS (SELECT 1 ${held} AND held.country = ${country})`;
      const fits = sql`CASE WHEN ${isHeld} THEN 0 ELSE (SELECT count(*) ${held}) < ${MAX_BLOCKS_PER_DAY} END`;
      const [, , marked] = await db.batch([
        db
          .insert(agentBlocks)
          .select(sql`SELECT id, ${country}, ${now} FROM ${agentTokens} WHERE ${away} AND ${fits}`)
          .onConflictDoUpdate({
            target: [agentBlocks.tokenId, agentBlocks.country],
            set: { blockedAt: sql`excluded.blocked_at` },
            setWhere: lt(agentBlocks.blockedAt, today),
          }),
        record,
        db
          .update(agentTokens)
          .set({ blockNotifiedAt: now })
          .where(and(eq(agentTokens.id, tokenId), recorded))
          .returning({ id: agentTokens.id }),
      ]);
      return marked.length === 1;
    },
  };
}

/** 画面に見せる、使った記録 */
export function agentUseStore(d1: D1Database): AgentUseStore {
  const db = drizzle(d1);
  return {
    async list(accountId, tokenId, now) {
      const own = and(
        eq(agentTokens.id, tokenId),
        eq(agentTokens.accountId, accountId),
        isNull(agentTokens.stoppedAt),
        gt(agentTokens.expiresAt, now),
      );
      const [[token], rows] = await db.batch([
        db.select({ id: agentTokens.id }).from(agentTokens).where(own),
        db
          .select()
          .from(agentUses)
          .where(
            and(
              sql`${agentUses.tokenId} = (SELECT id FROM ${agentTokens} WHERE ${own})`,
              gte(agentUses.day, oldestAgentUseDay(now)),
            ),
          )
          .orderBy(desc(agentUses.day), desc(agentUses.lastAt)),
      ]);
      if (!token) return undefined;
      return rows.map(
        ({ day, country, asn, network, isNew, reads, writes, deletes, lastAt }): AgentUse => ({
          ...{ day, reads, writes, deletes, lastAt },
          place: country === '' ? null : { country, asn, network, isNew },
        }),
      );
    },
  };
}

/** 30 日たった記録と、断ったことの記録を消す。トークンの行を消すと、残りも一緒に消える */
export async function deleteOldUses(d1: D1Database, now: number): Promise<void> {
  const db = drizzle(d1);
  await db.batch([
    db.delete(agentUses).where(lt(agentUses.day, oldestAgentUseDay(now))),
    db.delete(agentBlocks).where(lte(agentBlocks.blockedAt, oldestBlock(now))),
  ]);
}

/** 画面に見せる、断ったことの記録は、これより後のもの */
export const oldestBlock = (now: number): number => now - 30 * DAY;

const added = (name: keyof AgentUseCounts) => ({
  [name]: sql`${agentUses[name]} + excluded.${sql.raw(name)}`,
});
