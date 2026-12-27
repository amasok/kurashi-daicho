import type { AccountKey, AuthKey, Bytes, VaultKey } from '@torisetsu/crypto';
import type {
  AgentPermissions,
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

export interface StoredAgent extends SealedAgent {
  readonly createdAt: number;
  readonly expiresAt: number;
  /** UTC の日付 (YYYY-MM-DD) */
  readonly lastUsedOn: string | null;
  /** いまの鍵の包みがある、共有の保管庫 */
  readonly sharedVaultIds: readonly string[];
}

export interface AgentApi {
  list(): Promise<{ readonly creatable: boolean; readonly agents: readonly StoredAgent[] }>;
  /** 同じ ID と同じ中身なら、何度送っても 1 つだけ作る */
  create(token: NewAgentToken, authKey: AuthKey): Promise<void>;
  stop(id: string): Promise<void>;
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
