import type { HouseholdResponse } from '@torisetsu/contract/household';
import { HOUSEHOLD_ROUTES } from '@torisetsu/contract/routes';
import { Hono } from 'hono';
import { type HouseholdEnv, requireOpen } from './respond.ts';

/**
 * `/api/household` の下に置く。1 つ前の画面が、受け取るたびに呼ぶ。入っていないときと同じ形を返して、
 * 入口を出させない。1 リリースの後で消す
 */
export function singleHouseholdRoutes() {
  const routes = new Hono<HouseholdEnv>();
  routes.use(requireOpen);
  routes.get(HOUSEHOLD_ROUTES.single.path, (c) =>
    c.json<HouseholdResponse>({ enabled: false, household: null }),
  );
  return routes;
}
