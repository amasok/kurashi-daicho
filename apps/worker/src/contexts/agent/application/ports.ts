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

/** トークンから開いた、1 つの要求の間の権限。鍵は、包まれたまま */
export interface AgentSession extends AgentPermissions {
  /** トークンの ID */
  readonly id: string;
  readonly accountId: string;
  readonly vaultId: string;
  readonly keyVersion: number;
  readonly keyWrap: string;
}

export interface AgentSessionStore {
  /** 止めた・切れた・切り離した・知らないトークンは、どれも undefined */
  find(lookup: string, now: number): Promise<AgentSession | undefined>;
  /** 道具を呼ぶ 1 回を数える。まだ使えることも、同じ文で確かめる。断るときは、1 行も書かない */
  countCall(
    session: AgentSession,
    now: number,
  ): Promise<'counted' | 'daily-limit' | 'unauthenticated'>;
}

/** 暗号文のままの製品。「消したもの」は入らない */
export interface SealedProduct {
  readonly id: string;
  readonly version: number;
  readonly keyVersion: number;
  /** 保管庫の中での、変更の番号 */
  readonly change: number;
  readonly record: string;
}

/** どちらも、トークンがもう使えなければ undefined */
export interface ProductReader {
  /** `after` より後に変わったもの。1 回の要求で復号できる分だけ */
  page(
    session: AgentSession,
    after: number,
    now: number,
  ): Promise<{ readonly products: SealedProduct[]; readonly more: boolean } | undefined>;
  /** なければ null */
  find(session: AgentSession, id: string, now: number): Promise<SealedProduct | null | undefined>;
}

/** エージェントからの要求に答えるときに使うもの */
export interface McpDependencies {
  readonly sessions: AgentSessionStore;
  readonly products: ProductReader;
  readonly now: () => number;
}

export interface AgentDependencies {
  readonly tokens: AgentTokenStore;
  /** 新しく作れるか。切っている間も、一覧と止めることはできる */
  readonly creatable: boolean;
  readonly now: () => number;
}
