import { ratesResponseSchema } from '@torisetsu/contract/rates';
import type { RatesPorts } from '../application/rates.ts';

const KEY = 'torisetsu-rates';

/** 端末の控え。だれのものでもない値なので、ログアウトしても消さない。壊れていれば、ないものとして扱う */
export const ratesMemory = (
  browser: Pick<Window, 'localStorage'> = window,
): RatesPorts['memory'] => ({
  load() {
    try {
      const kept = JSON.parse(browser.localStorage.getItem(KEY) ?? 'null') as unknown;
      const { data } = ratesResponseSchema.safeParse(kept);
      const { checkedAt } = (kept ?? {}) as { readonly checkedAt?: unknown };
      if (!data || typeof checkedAt !== 'number') return null;
      return { checkedAt, rates: data.usd.map(([on, sen]) => ({ on, sen })) };
    } catch {
      return null;
    }
  },
  save({ checkedAt, rates }) {
    try {
      const usd = rates.map(({ on, sen }) => [on, sen]);
      browser.localStorage.setItem(KEY, JSON.stringify({ checkedAt, usd }));
    } catch {
      // 控えられなければ、次に開いたときに受け取り直す
    }
  },
});
