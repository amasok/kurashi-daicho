import type { RatesResponse } from '@torisetsu/contract/rates';
import { RATES_ROUTES } from '@torisetsu/contract/routes';
import type { ErrorResponse } from '@torisetsu/contract/system';
import { Hono } from 'hono';
import { hasState, type Session } from '../../identity/index.ts';
import type { RateStore } from '../application/daily-rate.ts';

/** app/ のミドルウェアが、要求ごとに入れておくもの */
export interface RatesVariables {
  rates: Pick<RateStore, 'list'>;
  session: Session | undefined;
}

/** `/api/rates` の下に置く。開いたセッションが要る */
export function ratesRoutes() {
  const routes = new Hono<{ Variables: RatesVariables }>();

  // どの日が要るかは受け取らず、いつも全部を返す
  routes.get(RATES_ROUTES.list.path, async (c) => {
    const { session, rates } = c.var;
    if (!session) return c.json<ErrorResponse>({ error: 'unauthenticated' }, 401);
    if (!hasState(session, 'open')) return c.json<ErrorResponse>({ error: 'forbidden' }, 403);
    const usd = await rates.list();
    return c.json<RatesResponse>({ usd: usd.map(({ on, sen }) => [on, sen]) });
  });

  return routes;
}
