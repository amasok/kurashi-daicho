import {
  hasManual,
  type ManualProblem,
  manualToFetch,
  type Product,
  readFetchUrl,
  withFoundManual,
} from '@torisetsu/domain/library';
import type { ManualChecker } from './ports.ts';

/** 渡された URL を残さなかった理由。`already_attached` は、説明書がもうあるので、確かめてもいない */
export type ManualUrlProblem = ManualProblem | 'already_attached';

/** その URL を、まだ確かめる要があるか。送り直しで、もう残してあれば要らない */
export const needsCheck = (product: Product, manualUrl: string | undefined): boolean =>
  manualUrl !== undefined &&
  !hasManual(product) &&
  manualToFetch(product)?.url !== readFetchUrl(manualUrl);

/**
 * URL の先頭だけを見に行き、よければ残す。PDF は、次に開いた端末が取ってくる
 * @returns `problem` があれば、製品は変えていない
 */
export async function attachManual(
  manuals: ManualChecker,
  product: Product,
  manualUrl: string,
  warrantyId?: string,
): Promise<{ readonly product: Product; readonly problem?: ManualProblem }> {
  const url = readFetchUrl(manualUrl);
  const problem = url === undefined ? 'unreachable' : await manuals.check(url);
  return url === undefined || problem
    ? { product, problem: problem ?? 'unreachable' }
    : {
        product: withFoundManual(product, {
          url,
          documentId: crypto.randomUUID(),
          ...(warrantyId !== undefined && { warrantyId }),
        }),
      };
}
