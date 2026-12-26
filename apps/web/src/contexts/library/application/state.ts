import type { NewerProduct, Product } from '@torisetsu/domain/library';
import type { LibraryErrorCode } from './ports.ts';

/** 画面に出す、1 つの製品 */
export interface ProductEntry {
  readonly id: string;
  readonly version: number;
  /** 版を受け取ったときの、サーバーの世代 */
  readonly generation: number;
  readonly product: Product | NewerProduct;
  /**
   * 直せない理由。
   * - `newer`: 新しい画面が書いた
   * - `unread`: この後の変更を、まだ読めていない
   */
  readonly locked: 'newer' | 'unread' | null;
  /** 消した日時 (サーバーの時計)。消していないか、まだ分からなければ null */
  readonly deletedAt: number | null;
}

export interface LibraryState {
  /**
   * - `closed`: アカウントが開いていない
   * - `opening`: 端末の控えを開いている
   * - `unavailable`: 製品の機能が切になっている
   */
  readonly status: 'closed' | 'opening' | 'open' | 'unavailable';
  /** 「消したもの」も入る */
  readonly entries: readonly ProductEntry[];
  /** 1 度は最後まで受け取った。まだなら、製品がないとは言えない */
  readonly complete: boolean;
  readonly receiving: boolean;
  /** 最後に受け取ろうとしたときの失敗 */
  readonly problem: LibraryErrorCode | null;
  /** 読めない変更の数 */
  readonly unread: number;
  /** 端末に控えを置けない。画面を閉じるまで、メモリだけで使う */
  readonly storageFailed: boolean;
}

export const CLOSED: LibraryState = {
  status: 'closed',
  entries: [],
  complete: false,
  receiving: false,
  problem: null,
  unread: 0,
  storageFailed: false,
};

/** 書けなかった理由 */
export type WriteProblem =
  | LibraryErrorCode
  /** ほかの端末で変わっていた。新しい内容は受け取ってある */
  | 'changed'
  /** 直せないもの (ProductEntry の locked) */
  | 'locked'
  | 'too-large'
  /** 入力が、製品の決まりに合わない */
  | 'invalid';

export const isDeleted = ({ product }: ProductEntry): boolean => product.deletedAt !== undefined;
