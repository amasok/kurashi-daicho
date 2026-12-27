import type { AuthKey, Bytes } from '@torisetsu/crypto';
import type { AgentPermissions } from '@torisetsu/domain/agent';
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
}

export interface StoredAgent extends SealedAgent {
  readonly createdAt: number;
  readonly expiresAt: number;
  /** UTC の日付 (YYYY-MM-DD) */
  readonly lastUsedOn: string | null;
}

export interface AgentApi {
  list(): Promise<{ readonly creatable: boolean; readonly agents: readonly StoredAgent[] }>;
  /** 同じ ID と同じ中身なら、何度送っても 1 つだけ作る */
  create(token: NewAgentToken, authKey: AuthKey): Promise<void>;
  stop(id: string): Promise<void>;
}

export interface AgentPorts {
  readonly api: AgentApi;
  readonly vaultKeyWraps: () => Promise<VaultKeyWrap[]>;
  /** サーバーのセッションが、開いているアカウントのものかを確かめてから聞く。ほかのタブとも 1 つずつ行う */
  readonly asOpened: <T>(question: () => Promise<T>) => Promise<T>;
  /** サーバーが「ログインしていない」と答えた */
  readonly sessionLost: () => void;
}
