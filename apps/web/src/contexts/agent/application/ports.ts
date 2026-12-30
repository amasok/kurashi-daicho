import type { AccountKey, AuthKey, Bytes, VaultKey } from '@torisetsu/crypto';
import type {
  AgentAssetScope,
  AgentIdleDays,
  AgentLoosening,
  AgentPause,
  AgentPermissions,
  AgentTightening,
  AgentVaultSetting,
  AgentVaultSettings,
} from '@torisetsu/domain/agent';
import type { VaultKeyWrap } from '../../vault/index.ts';

export type AgentErrorCode =
  | 'unreachable'
  | 'too-many-requests'
  | 'unauthenticated'
  /** 使えるものの数に達した */
  | 'too-many-agents'
  /** 今日、アプリ全体で作れる数に達した */
  | 'daily-limit'
  /** いつもの国の数に達した */
  | 'too-many-countries'
  /** 見ることだけができるアカウント */
  | 'read-only'
  /** 機能が切か、もうない */
  | 'closed'
  /** 送ったものが、いまの鍵や形に合わない */
  | 'rejected'
  /** 使うと決めた共有の保管庫の、鍵を開けない */
  | 'vault-unavailable'
  | 'trouble';

/** サーバーの答え。中身や、送った値は持たない */
export class AgentError extends Error {
  readonly code: AgentErrorCode;

  constructor(code: AgentErrorCode) {
    super(code);
    this.code = code;
  }
}

interface SealedAgent extends AgentPermissions {
  readonly id: string;
  /** 名前の暗号文 */
  readonly name: Bytes;
  readonly vaultId: string;
  readonly keyVersion: number;
}

export interface NewAgentToken extends SealedAgent {
  /** トークンから導いた、探すための値。トークンは送らない */
  readonly lookup: Bytes;
  readonly keyWrap: Bytes;
  /** 一緒に使う、共有の保管庫 */
  readonly shared: readonly SharedWrap[];
  readonly idleDays: AgentIdleDays;
  readonly assetScope: AgentAssetScope;
}

/** トークンから導いた鍵で包んだ、共有の VK */
export interface SharedWrap {
  readonly vaultId: string;
  readonly keyVersion: number;
  readonly keyWrap: Bytes;
}

/** 開いた、共有の保管庫の鍵 */
export interface SharedVaultKey {
  readonly id: string;
  readonly keyVersion: number;
  readonly key: VaultKey;
}

/** 一時停止のこと */
export interface AgentRest {
  /** だれが止めたか。使えるなら null */
  readonly paused: AgentPause | null;
  readonly idleDays: AgentIdleDays;
  /** 止まっている間に、最後に使おうとされた UTC の日付 (YYYY-MM-DD) */
  readonly triedOn: string | null;
  /** 保管庫の鍵が替わって、もう使えない */
  readonly isOutdated: boolean;
}

/** 使える国のこと */
export interface AgentPlaces {
  /** どの国からでも使える */
  readonly anywhere: boolean;
  /** いつもの国の、2 文字の符号。まだ覚えていなければ null */
  readonly countries: readonly string[] | null;
  /** 断った国と、その日のはじめの日時。新しい順。いまは使える国は入らない */
  readonly blocked: readonly { readonly country: string; readonly at: number }[];
}

/** 1 日の、1 つの場所からの利用 */
export interface AgentUse {
  /** 日本の日付 (YYYY-MM-DD) */
  readonly day: string;
  /** null は、サーバーが分けて残せる数を超えた分をまとめた「そのほか」 */
  readonly place: {
    readonly country: string;
    /** ネットワークの番号。分からなければ 0 */
    readonly asn: number;
    readonly network: string;
    readonly isNew: boolean;
  } | null;
  readonly reads: number;
  readonly writes: number;
  readonly deletes: number;
  readonly lastAt: number;
}

export interface StoredAgent extends SealedAgent {
  readonly createdAt: number;
  readonly expiresAt: number;
  /** UTC の日付 (YYYY-MM-DD) */
  readonly lastUsedOn: string | null;
  /** いまの鍵の包みがある、共有の保管庫 */
  readonly sharedVaultIds: readonly string[];
  /** 資産を見せる範囲。まだ選んでいなければ null (見せない)。1 つ前の Worker は返さず、undefined になる */
  readonly assetScope: AgentAssetScope | null | undefined;
  /** 1 つ前の Worker は返さない。そのときは null */
  readonly rest: AgentRest | null;
  /** 1 つ前の Worker は返さない。そのときは null */
  readonly places: AgentPlaces | null;
}

export interface AgentApi {
  list(): Promise<{ readonly creatable: boolean; readonly agents: readonly StoredAgent[] }>;
  /** 同じ ID と同じ中身なら、何度送っても 1 つだけ作る */
  create(token: NewAgentToken, authKey: AuthKey): Promise<void>;
  stop(id: string): Promise<void>;
  /** 使った記録。新しい日が先 */
  uses(id: string): Promise<readonly AgentUse[]>;
  /** 一時停止するか、止まるまでの日数を短くするか、資産を見せる範囲を狭めるか、使える国を減らす */
  tighten(id: string, change: AgentTightening): Promise<void>;
  /** 再開するか、止まるまでの日数を長くするか、資産を見せる範囲を広げるか、使える国を増やす */
  loosen(id: string, change: AgentLoosening, authKey: AuthKey): Promise<void>;
  /** 自分だけの保管庫の、エージェントの設定 */
  vault(): Promise<AgentVaultSettings>;
  /** @param authKey 許すときだけ渡す。null なら止める */
  setVault(setting: AgentVaultSetting, authKey: AuthKey | null): Promise<void>;
}

export interface AgentPorts {
  readonly api: AgentApi;
  readonly vaultKeyWraps: () => Promise<VaultKeyWrap[]>;
  /** 選んだ共有の保管庫の鍵を開く。使い終わったら、呼び出し側が `key` を消す */
  readonly sharedVaultKeys: (
    accountId: string,
    accountKey: AccountKey,
    ids: readonly string[],
  ) => Promise<readonly SharedVaultKey[]>;
  /** サーバーのセッションが、開いているアカウントのものかを確かめてから聞く。ほかのタブとも 1 つずつ行う */
  readonly asOpened: <T>(question: () => Promise<T>) => Promise<T>;
  /** サーバーが「ログインしていない」と答えた */
  readonly sessionLost: () => void;
}
