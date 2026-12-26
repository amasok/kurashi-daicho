import type { Session } from '../../identity/index.ts';

export type OpenSession = Extract<Session, { state: 'open' }>;

/** どの製品か。ID はどちらも端末が作ったもの */
export interface ProductKey {
  readonly vaultId: string;
  readonly productId: string;
}

export interface StoredProduct {
  readonly id: string;
  readonly version: number;
  readonly keyVersion: number;
  readonly change: number;
  readonly changedAt: number;
  readonly deletedAt: number | null;
  /** 完全に消したら null */
  readonly record: string | null;
}

export interface ProductPage {
  readonly products: StoredProduct[];
  readonly more: boolean;
}

export interface ProductWrite extends ProductKey {
  readonly writeId: string;
  readonly baseVersion: number;
  readonly keyVersion: number;
  readonly record: string;
  readonly deleted: boolean;
}

/** 書けなかった理由 */
export type Refusal =
  | 'unauthenticated'
  /** 付け戻しで切り離されたアカウントは、読むだけ */
  | 'read-only'
  /** 保管庫か製品がないか、ほかの人のもの */
  | 'not-found'
  | 'version-conflict'
  | 'vault-key-changed'
  /** 送信の ID を、ほかの書き込みに使っている */
  | 'write-id-reused'
  | 'too-many-products'
  | 'storage-full'
  | 'daily-limit';

export interface ProductStore {
  /** `after` より後の変更。保管庫を開けなければ undefined */
  list(
    session: OpenSession,
    vaultId: string,
    after: number,
    now: number,
  ): Promise<ProductPage | undefined>;
  /** 同じ送信がもう書けていれば、書かずに 'done' を返す */
  put(session: OpenSession, write: ProductWrite, now: number): Promise<'done' | Refusal>;
  /** 版が同じで、消した状態のときだけ、完全に消す。もう消えていれば 'done' を返す */
  purge(
    session: OpenSession,
    product: ProductKey,
    version: number,
    now: number,
  ): Promise<'done' | Refusal>;
  /** 本人の記録の合計 (バイト) */
  recordBytes(accountId: string): Promise<number>;
}

export interface LibraryDependencies {
  readonly products: ProductStore;
  /** いまの世代 (docs/stage-3.md の「受け取る」) */
  readonly generation: number;
  readonly now: () => number;
}
