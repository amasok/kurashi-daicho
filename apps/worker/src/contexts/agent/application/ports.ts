import type { AgentPermissions } from '@torisetsu/domain/agent';
import type { ManualProblem } from '@torisetsu/domain/library';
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
  /** 名前の暗号文 */
  readonly name: string;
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

export interface SealedPage {
  readonly products: SealedProduct[];
  readonly more: boolean;
  /** 同じ時点の保管庫の、最後の変更の番号。「消したもの」の分も入る */
  readonly latest: number;
}

/** どちらも、トークンがもう使えなければ undefined */
export interface ProductReader {
  /** `after` より後に変わったもの。1 回の要求で復号できる分だけ */
  page(session: AgentSession, after: number, now: number): Promise<SealedPage | undefined>;
  /** 「消したもの」に移したか、完全に消したものは 'deleted'。ないものと、ほかの人のものは null */
  find(
    session: AgentSession,
    id: string,
    now: number,
  ): Promise<SealedProduct | 'deleted' | null | undefined>;
}

/** 新しい製品の暗号文。ID は、どちらもサーバーが作る */
export interface NewProduct {
  readonly productId: string;
  readonly writeId: string;
  readonly record: string;
  /** 似たものがないと確かめたときの、`SealedPage` の `latest` */
  readonly compared: number;
}

/** 足せなかった理由 */
export type AddRefusal =
  /** 確かめた後に、トークンが使えなくなった */
  | 'unauthenticated'
  /** 追加の許可がない */
  | 'read-only'
  /** 確かめた後に、保管庫が変わった */
  | 'vault-changed'
  | 'too-many-products'
  | 'storage-full'
  /** アプリ全体で、1 日に製品を書ける回数 */
  | 'daily-limit'
  /** 1 人が、1 日に足すか直せる回数。消すときは、消せる回数 */
  | 'account-daily-limit'
  /** 新しく作った ID が、もう使われていた、など。起きないはずのもの */
  | 'not-found'
  | 'version-conflict'
  | 'vault-key-changed'
  | 'write-id-reused';

export interface ProductAdder {
  /** トークンの許可・回数・`compared` のどれも、書く文の条件で確かめる。断るときは、1 行も書かない */
  add(session: AgentSession, product: NewProduct, now: number): Promise<'done' | AddRefusal>;
}

/**
 * 書く文が確かめる許可と、数える回数を決める
 * - `edit`: 項目を足すか、書き換える
 * - `empty`: 項目を空にするか、保証かリンクを消す。`edit` と一緒でもよい
 * - `delete`: 製品を「消したもの」に移す
 */
export type EditAction = 'edit' | 'empty' | 'delete';

/** いまある製品の、新しい暗号文 */
export interface ProductEdit {
  readonly action: EditAction;
  readonly productId: string;
  readonly writeId: string;
  /** 読んだ版。書いた後は 1 つ進む */
  readonly baseVersion: number;
  readonly record: string;
  /** 記録が使っているファイル。ここから漏れたものは、製品から外れる */
  readonly fileIds: readonly string[];
}

/** 直すか消すことが、できなかった理由 */
export type EditRefusal =
  | Exclude<AddRefusal, 'vault-changed'>
  /** 使っているファイルが、サーバーにない */
  | 'files-refused';

export interface ProductEditor {
  /** トークンの許可・回数・版のどれも、書く文の条件で確かめる。断るときは、1 行も書かない */
  write(session: AgentSession, edit: ProductEdit, now: number): Promise<'done' | EditRefusal>;
}

export interface ManualChecker {
  /** 先頭だけを読んで、説明書の PDF として取ってこられそうかを確かめる。よければ null */
  check(url: string): Promise<ManualProblem | null>;
}

/** エージェントからの要求に答えるときに使うもの */
export interface McpDependencies {
  readonly sessions: AgentSessionStore;
  readonly products: ProductReader;
  readonly adder: ProductAdder;
  readonly editor: ProductEditor;
  readonly manuals: ManualChecker;
  readonly now: () => number;
}

export interface AgentDependencies {
  readonly tokens: AgentTokenStore;
  /** 新しく作れるか。切っている間も、一覧と止めることはできる */
  readonly creatable: boolean;
  readonly now: () => number;
}
