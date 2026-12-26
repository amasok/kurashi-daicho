import type { Product } from '@torisetsu/domain/library';
import type { LibraryErrorCode, ProductWrite } from './ports.ts';

/** 直す元になった版。版の番号は、同じ世代の中でだけ比べられる */
export interface Base {
  readonly version: number;
  readonly generation: number;
}

/** 送る内容。応答が届かなければ、同じものを送り直す */
export interface Attempt {
  readonly vaultId: string;
  readonly write: ProductWrite;
  readonly product: Product;
}

/** 新しい内容を受け取れば、やり直せる */
export const isConflict = (problem: LibraryErrorCode): boolean =>
  problem === 'version-conflict' || problem === 'generation-changed';

/** 前に送ったものが、書けているかもしれない。同じものを送り直して確かめる */
export const mayHaveWritten = (problem: LibraryErrorCode): boolean =>
  !isConflict(problem) && problem !== 'too-many-products' && problem !== 'storage-full';
