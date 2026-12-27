import type { NewerProduct, Product } from '@torisetsu/domain/library';
import type { Unsent } from './ports.ts';

/** 端末に残っている、1 人の送信待ち */
export interface UnsentGroup {
  readonly accountId: string;
  /** 捨てるときに渡す。見せた後に書き換わったものを、捨てないため */
  readonly revisions: readonly string[];
}

export function unsentGroups(unsent: readonly Unsent[]): UnsentGroup[] {
  const accountIds = [...new Set(unsent.map(({ accountId }) => accountId))];
  return accountIds.map((accountId) => ({
    accountId,
    revisions: unsent
      .filter((found) => found.accountId === accountId)
      .map(({ pending }) => pending.revision),
  }));
}

/** 書き出すファイル。暗号化していない */
export interface ProductsFile {
  readonly json: string;
  readonly count: number;
  /** 開けずに、入れられなかった数 */
  readonly missing: number;
  /** 入れた送信待ち。この分だけは、端末から消しても残る */
  readonly revisions: readonly string[];
}

export function exportProducts(
  found: readonly {
    readonly id: string;
    readonly revision: string;
    readonly product: Product | NewerProduct | null;
  }[],
  exportedAt: number,
): ProductsFile {
  const products = found.flatMap(({ id, product }) => (product ? [{ id, ...product }] : []));
  const missing = found.length - products.length;
  const contents = {
    app: 'torisetsu',
    exportedAt: new Date(exportedAt).toISOString(),
    products,
    missing,
  };
  return {
    json: JSON.stringify(contents, null, 2),
    count: products.length,
    missing,
    revisions: found.flatMap(({ revision, product }) => (product ? [revision] : [])),
  };
}
