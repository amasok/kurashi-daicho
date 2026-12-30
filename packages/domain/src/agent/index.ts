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

/** 資産 (株・投資信託・債券・金・暗号資産・現金と預金) を、エージェントにどこまで見せるか。狭い順 */
export const AGENT_ASSET_SCOPES = [
  /** 見せない。あることも伝えない */
  'none',
  /** 値段の更新に要るものだけ */
  'prices',
  'all',
] as const;
export type AgentAssetScope = (typeof AGENT_ASSET_SCOPES)[number];
/** 新しくつなぐときの、はじめの値 */
export const DEFAULT_AGENT_ASSET_SCOPE = 'none' satisfies AgentAssetScope;

/** 見せる範囲を広げる変更か。鍵の証しが要る。null は、まだ選んでいない (見せない) */
export const widensAssets = (from: AgentAssetScope | null, to: AgentAssetScope): boolean =>
  AGENT_ASSET_SCOPES.indexOf(to) > AGENT_ASSET_SCOPES.indexOf(from ?? 'none');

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

/** いつもの国として覚える数の上限 */
export const MAX_AGENT_COUNTRIES = 3;

/** 国が分からない。いつもの国にはできない */
export const UNKNOWN_COUNTRY = 'XX';
/** 発信元を隠す仕組みの Tor。国ではないので、いつもの国にはできない */
export const TOR_COUNTRY = 'T1';

/** いつもの国にできる、2 文字の符号か */
export const isCountry = (code: string): boolean =>
  /^[A-Z]{2}$/.test(code) && code !== UNKNOWN_COUNTRY;

/** 国の名前。知らない符号は、そのまま返す */
export function countryName(code: string): string {
  if (code === TOR_COUNTRY) return 'Tor（発信元を隠す仕組み）';
  if (!isCountry(code)) return '分からない国';
  return new Intl.DisplayNames('ja', { type: 'region', style: 'short' }).of(code) ?? code;
}

const JAPAN = 9 * 60 * 60_000;

/** 使った記録を残す日数。今日も入れて数える */
export const AGENT_USE_DAYS = 30;
/** 使った記録の「日」。日本の日付 (YYYY-MM-DD) */
export const agentUseDay = (time: number): string =>
  new Date(time + JAPAN).toISOString().slice(0, 10);
/** この日から後の記録を見せる。前のものは消す */
export const oldestAgentUseDay = (now: number): string =>
  agentUseDay(now - (AGENT_USE_DAYS - 1) * DAY);

/** 許すほうの変更。鍵を開いてから行う */
export type AgentLoosening =
  | { readonly change: 'resume' }
  | { readonly change: 'idle'; readonly idleDays: AgentIdleDays }
  | { readonly change: 'assets'; readonly scope: AgentAssetScope }
  | { readonly change: 'allow-country'; readonly country: string }
  /** どの国からでも使えるようにする */
  | { readonly change: 'anywhere' };

/** 止めるほうの変更。急いでできるように、鍵の証しを求めない */
export type AgentTightening =
  | { readonly change: 'pause' }
  | { readonly change: 'idle'; readonly idleDays: AgentIdleDays }
  | { readonly change: 'assets'; readonly scope: AgentAssetScope }
  | { readonly change: 'forbid-country'; readonly country: string }
  /** いつもの国からだけ使えるように戻す */
  | { readonly change: 'usual-countries' };

export type AgentRestChange = AgentLoosening | AgentTightening;
