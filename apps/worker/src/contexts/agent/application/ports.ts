import type { AgentPermissions } from '@torisetsu/domain/agent';
import type { KeyChange, OpenSession } from '../../identity/index.ts';

/** サーバーに置くもの。トークンも名前も、サーバーには読めない形で届く */
interface SealedToken extends AgentPermissions {
  readonly id: string;
  /** 名前の暗号文 */
  readonly name: string;
  readonly vaultId: string;
  readonly keyVersion: number;
}

export interface NewAgentToken extends SealedToken {
  /** トークンから導いた、探すための値 */
  readonly lookup: string;
  readonly keyWrap: string;
}

export interface AgentToken extends SealedToken {
  readonly createdAt: number;
  readonly expiresAt: number;
  /** UTC の日付 */
  readonly lastUsedOn: string | null;
}

/** 書けなかった理由 */
export type CreateRefusal =
  /** 確かめた後に、ログアウトなどで使えなくなった */
  | 'unauthenticated'
  /** 見ることだけができるアカウント */
  | 'read-only'
  | 'proof-rejected'
  /** 保管庫がないか、開けない */
  | 'not-found'
  | 'vault-key-changed'
  /** 違う中身で、同じ ID か同じ値が使われている。止めたものも同じ */
  | 'id-taken'
  | 'too-many-tokens'
  | 'daily-limit';

export interface AgentTokenStore {
  /** いま使えるもの。新しい順 */
  list(accountId: string, now: number): Promise<AgentToken[]>;
  /**
   * トークン・鍵の包み・知らせを、すべて書くか、どれも書かない。数の上限も、書く文の条件で確かめる。
   * 同じものがもう書けていれば、何も書かずに 'resumed' を返す。
   */
  create(token: NewAgentToken, change: KeyChange): Promise<'created' | 'resumed' | CreateRefusal>;
  /**
   * すぐに使えなくし、鍵の包みを消す。もう止まっていても 'stopped' を返す。
   * ほかの人のものは、ないのと同じにする。
   */
  stop(
    session: OpenSession,
    id: string,
    now: number,
  ): Promise<'stopped' | 'not-found' | 'unauthenticated'>;
}

export interface AgentDependencies {
  readonly tokens: AgentTokenStore;
  /** 新しく作れるか。切っている間も、一覧と止めることはできる */
  readonly creatable: boolean;
  readonly now: () => number;
}
