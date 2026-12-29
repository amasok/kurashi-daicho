/** エージェントのトークンが使える長さ (ミリ秒)。延ばせない */
export const AGENT_TOKEN_LIFETIME = 90 * 24 * 60 * 60_000;

/** 1 人が同時に使えるトークンの数。断るのはサーバー */
export const MAX_AGENT_TOKENS = 5;

/** 1 つのトークンで使える、共有の保管庫の数。自分だけの保管庫は数えない。断るのはサーバー */
export const MAX_AGENT_SHARED_VAULTS = 10;

/** エージェントに付ける名前の長さの上限 */
export const MAX_AGENT_NAME_LENGTH = 40;

/** 選べる許可。閲覧は必ず付くので、ここには入れない */
export interface AgentPermissions {
  /** 製品を足す。人が入れた項目も書き換えられる */
  readonly canAdd: boolean;
  readonly canDelete: boolean;
}

/** 保管庫ごとの、エージェントの設定 */
export const AGENT_VAULT_SETTINGS = [
  /** 使わせる */
  'access',
  /** 種類「人」を見せる */
  'people',
] as const;
export type AgentVaultSetting = (typeof AGENT_VAULT_SETTINGS)[number];
export type AgentVaultSettings = Readonly<Record<AgentVaultSetting, boolean>>;

/** 使わなかったら止めるまでの日数の、選択肢 */
export const AGENT_IDLE_DAYS = [3, 7, 14, 30] as const;
/** null は、自動では止めない */
export type AgentIdleDays = (typeof AGENT_IDLE_DAYS)[number] | null;
/** 新しくつなぐときの、はじめの値 */
export const DEFAULT_AGENT_IDLE_DAYS = 14 satisfies AgentIdleDays;

/** だれが止めたか。`idle` は、使わなかったので止まった */
export const AGENT_PAUSES = ['person', 'idle'] as const;
export type AgentPause = (typeof AGENT_PAUSES)[number];

export interface AgentTimes {
  readonly createdAt: number;
  /** UTC の日付 (YYYY-MM-DD) */
  readonly lastUsedOn: string | null;
  readonly resumedAt: number | null;
  readonly pausedAt: number | null;
  readonly idleDays: AgentIdleDays;
}

const DAY = 24 * 60 * 60_000;

/**
 * 使わなければ止まる時刻。自動で止めないなら null。
 *
 * 使った時刻は日付しか残らないので、その日の終わりから数える。選んだ日数より早くは止まらず、長くても
 * 1 日遅れるだけになる。サーバーの読み書きする文にも、同じ計算を入れてある
 * (`apps/worker/src/contexts/agent/infrastructure/pause.ts`)。
 */
export function agentIdlesAt({
  createdAt,
  lastUsedOn,
  resumedAt,
  idleDays,
}: AgentTimes): number | null {
  if (idleDays === null) return null;
  const usedUntil = lastUsedOn === null ? 0 : Date.parse(lastUsedOn) + DAY;
  return Math.max(createdAt, resumedAt ?? 0, usedUntil) + idleDays * DAY;
}

/** 止まっていれば、だれが、いつ止めたか。使えるなら null */
export function agentPauseOf(
  times: AgentTimes,
  now: number,
): { readonly by: AgentPause; readonly since: number } | null {
  if (times.pausedAt !== null) return { by: 'person', since: times.pausedAt };
  const idlesAt = agentIdlesAt(times);
  return idlesAt !== null && idlesAt <= now ? { by: 'idle', since: idlesAt } : null;
}

/** 自動で止まるまでを長くするか、止まらないようにする変更か。鍵の証しが要る */
export const loosensIdle = (from: AgentIdleDays, to: AgentIdleDays): boolean =>
  from !== null && (to === null || to > from);

/** 許すほうの変更。鍵を開いてから行う */
export type AgentLoosening =
  { readonly change: 'resume' } | { readonly change: 'idle'; readonly idleDays: AgentIdleDays };

/** 止めるほうの変更。急いでできるように、鍵の証しを求めない */
export type AgentTightening =
  { readonly change: 'pause' } | { readonly change: 'idle'; readonly idleDays: AgentIdleDays };

export type AgentRestChange = AgentLoosening | AgentTightening;
