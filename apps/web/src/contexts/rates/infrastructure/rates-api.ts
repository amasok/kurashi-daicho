import { ratesResponseSchema } from '@torisetsu/contract/rates';
import type { UsdRate } from '@torisetsu/domain/rates';

/** @param http 自分の API を呼ぶ */
export const loadRates =
  (http: { readonly get: (path: string) => Promise<unknown> }) =>
  async (): Promise<readonly UsdRate[]> => {
    const { usd } = ratesResponseSchema.parse(await http.get('/api/rates'));
    return usd.map(([on, sen]) => ({ on, sen }));
  };

/** 失敗の理由では、何も変えない */
export const ratesError = (reason: string): Error => new Error(reason);
