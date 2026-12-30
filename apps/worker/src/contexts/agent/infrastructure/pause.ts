import { type SQL, sql } from 'drizzle-orm';
import { agentTokens } from './schema.ts';

// 一時停止の条件 (docs/stage-4.md の「一時停止」)。どれも `agent_tokens` の行を見る。
// 計算は `@torisetsu/domain/agent` の `agentIdlesAt` と同じにする

const { createdAt, resumedAt, lastUsedDay, idleDays, pausedAt } = agentTokens;

/** 使わなければ止まる時刻。自動で止めないなら NULL */
const idlesAt = sql`(max(${createdAt}, coalesce(${resumedAt}, 0), coalesce(unixepoch(${lastUsedDay}, '+1 day') * 1000, 0)) + ${idleDays} * 86400000)`;

/** 人が止めたか、使わなかったので止まっている */
export const isPaused = (now: number | SQL): SQL =>
  sql`(${pausedAt} IS NOT NULL OR (${idlesAt} <= ${now}) IS TRUE)`;

/** 止まった日時。使わなかったので止まったなら、その時刻。使えるなら NULL */
export const pausedSince = (now: number): SQL<number | null> =>
  sql`coalesce(${pausedAt}, CASE WHEN ${idlesAt} <= ${now} THEN ${idlesAt} END)`;
