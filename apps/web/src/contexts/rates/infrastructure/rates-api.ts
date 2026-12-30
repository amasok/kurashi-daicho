import { ratesResponseSchema } from '@torisetsu/contract/rates';
import { RATES_ROUTES, type Url, urlOf } from '@torisetsu/contract/routes';
import type { UsdRate } from '@torisetsu/domain/rates';

/** @param http 自分の API を呼ぶ */
export const loadRates =
  (http: { readonly get: (path: Url<'GET'>) => Promise<unknown> }) =>
  async (): Promise<readonly UsdRate[]> => {
    const { usd } = ratesResponseSchema.parse(await http.get(urlOf(RATES_ROUTES.list)));
    return usd.map(([on, sen]) => ({ on, sen }));
  };

/** 失敗の理由では、何も変えない */
export const ratesError = (reason: string): Error => new Error(reason);
