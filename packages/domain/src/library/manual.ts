import type { Product } from './product.ts';

/** PDF を取ってこられなかった理由。エージェントに返すのも、記録に残すのも、この中のものだけ */
export const MANUAL_PROBLEMS = [
  /** 取得元に、ない */
  'not_found',
  'not_pdf',
  'too_large',
  /** 大きさが分からない。圧縮して返された、など */
  'unknown_size',
  /** つながらない、断られた、取りに行けない所に転送された、など */
  'unreachable',
] as const;
export type ManualProblem = (typeof MANUAL_PROBLEMS)[number];

/** 端末で開いてみて分かる理由も入れる */
export type ManualFailure = ManualProblem | 'password' | 'broken';

export interface FoundManual {
  readonly url: string;
  /** これから作る書類の ID */
  readonly documentId: string;
  /** その書類を、どの保証のものにするか */
  readonly warrantyId?: string;
}

/** 次に開いた端末が、取りに行くもの */
export function manualToFetch({ manual }: Pick<Product, 'manual'>): FoundManual | undefined {
  const { status, url, documentId, warrantyId } = manual ?? {};
  return status === 'found' && url !== undefined && documentId !== undefined
    ? { url, documentId, ...(warrantyId !== undefined && { warrantyId }) }
    : undefined;
}

/** エージェントが渡した URL を残す。確かめ終わったものだけを渡す */
export const withFoundManual = (product: Product, found: FoundManual): Product => ({
  ...product,
  manual: { status: 'found', ...found },
});

/** 取ってこられなかった。人が直したのではないので、`editedAt` は変えない */
export const withFailedManual = (product: Product, reason: ManualFailure): Product =>
  product.manual
    ? { ...product, manual: { ...product.manual, status: 'failed', reason } }
    : product;

/** もう一度取りに行く。URL が残っていなければ、何も変えない */
export function withManualRetried(product: Product, now: number): Product {
  const { url, documentId, warrantyId } = product.manual ?? {};
  return product.manual?.status === 'failed' && url !== undefined && documentId !== undefined
    ? {
        ...withFoundManual(product, {
          url,
          documentId,
          ...(warrantyId !== undefined && { warrantyId }),
        }),
        editedAt: now,
      }
    : product;
}

/**
 * `manual` から作った書類を、作る前に戻す。ほかの変更は残す
 * @param base 作る前の記録
 */
export function withoutFetched(product: Product, base: Product): Product {
  const { manual } = base;
  const isFetched = ({ id }: { readonly id: string }) => id === manual?.documentId;
  if (!manual || base.documents.some(isFetched) || !product.documents.some(isFetched)) {
    return product;
  }
  return {
    ...product,
    documents: product.documents.filter((document) => !isFetched(document)),
    manual: product.manual ?? manual,
  };
}
