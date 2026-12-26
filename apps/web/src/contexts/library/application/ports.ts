import type { Bytes } from '@torisetsu/crypto';

export type LibraryErrorCode =
  /** 届かなかったか、応答が返らなかった。サーバーで済んでいるかは分からない */
  | 'unreachable'
  | 'too-many-requests'
  /** アプリ全体で、1 日に書ける数に達した。UTC の次の日まで断られる */
  | 'daily-limit'
  /** 製品の機能が切になっている */
  | 'closed'
  /** セッションがない・切れた。端末のデータは消さない */
  | 'unauthenticated'
  /** 見ることだけができるアカウント */
  | 'read-only'
  /** 元にした版が、いまの版ではない */
  | 'version-conflict'
  /** サーバーが前の時点に戻された。はじめから受け取り直す */
  | 'generation-changed'
  | 'too-many-products'
  | 'storage-full'
  | 'trouble';

/** 種類だけを持つ。送った値や、応答の中身は入れない */
export class LibraryError extends Error {
  readonly code: LibraryErrorCode;

  constructor(code: LibraryErrorCode) {
    super(code);
    this.name = 'LibraryError';
    this.code = code;
  }
}

/** サーバーにある、製品の 1 つの版。中身は暗号文のまま */
export type ProductState = {
  readonly id: string;
  readonly version: number;
  /** 保管庫の中の変更の番号 */
  readonly change: number;
  readonly changedAt: number;
} & (
  | {
      readonly record: Bytes;
      readonly keyVersion: number;
      /** 消した日時 (サーバーの時計) */
      readonly deletedAt: number | null;
    }
  /** 完全に消した印 */
  | { readonly record: null }
);

export interface ProductPage {
  readonly generation: number;
  /** 変更の番号の順 */
  readonly products: readonly ProductState[];
  readonly more: boolean;
}

export interface ProductWrite {
  readonly productId: string;
  readonly generation: number;
  /** 送信の ID。応答が届かず送り直すときは、同じ中身に同じ ID を付ける */
  readonly writeId: string;
  /** 新しく足すときは 0 */
  readonly baseVersion: number;
  readonly keyVersion: number;
  readonly record: Bytes;
  readonly deleted: boolean;
}

/** 失敗はすべて LibraryError */
export interface LibraryApi {
  /** `after` より後の変更 */
  list(vaultId: string, after: number): Promise<ProductPage>;
  put(vaultId: string, write: ProductWrite): Promise<void>;
  purge(
    vaultId: string,
    product: { readonly id: string; readonly generation: number; readonly version: number },
  ): Promise<void>;
}

/** 受け取った版と、それを返したサーバーの世代。版の番号は、同じ世代の中でだけ比べられる */
export interface Copy {
  readonly generation: number;
  /** 自分が書いた。サーバーからは、まだ受け取っていない */
  readonly written?: true;
  readonly state: ProductState;
}

/** 端末に置く、1 つの製品 */
export interface HeldProduct {
  readonly id: string;
  /** 開いて確かめた、いちばん新しい版 */
  readonly copy: Copy | null;
  /** その後に受け取ったが、使えなかった版 */
  readonly unread: Copy | null;
}

/** どこまで受け取ったか */
export interface Position {
  readonly generation: number;
  readonly after: number;
  /** 1 度は最後まで受け取った。まだなら、製品がないとは言えない */
  readonly complete: boolean;
}

export interface StoredVault {
  readonly position: Position | null;
  readonly products: readonly HeldProduct[];
}

export interface StoredChange {
  /** null は、はじめから受け取り直す */
  readonly position: Position | null;
  readonly put: readonly HeldProduct[];
  /** 完全になくすもの */
  readonly remove: readonly string[];
}

/**
 * 端末に置く控え。どの操作も、全部できるか、何も変えないか。
 * 書けるのは、`admit` したアカウントの分だけ。その後で消されていれば、何もしない
 */
export interface LibraryStore {
  /** この人たちのほかの控えを、すべて消す */
  retain(accountIds: readonly string[]): Promise<void>;
  admit(accountId: string, vaultIds: readonly string[]): Promise<void>;
  load(accountId: string, vaultId: string): Promise<StoredVault>;
  /**
   * 読んでから書くまでの間に、ほかのタブの書き込みを挟まない
   * @param ids 読む製品
   * @param change いまあるものから、書くものを決める。null なら何も書かない
   */
  update(
    accountId: string,
    vaultId: string,
    ids: readonly string[] | 'all',
    change: (stored: StoredVault) => StoredChange | null,
  ): Promise<void>;
}

export interface LibraryPorts {
  readonly api: LibraryApi;
  readonly store: LibraryStore;
  /**
   * この端末に鍵を置いているアカウント。渡した先が終わるまで、変わらない。
   * null は、だれが戻ってくるかが分からないので、控えを消してはいけない
   */
  readonly withRemembered: <T>(
    work: (accountIds: readonly string[] | null) => Promise<T>,
  ) => Promise<T>;
  /** 書こうとしたら、ログインが切れていた */
  readonly sessionLost: () => void;
  readonly now: () => number;
}
