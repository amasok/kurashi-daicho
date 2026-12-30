import { VAULT_ROUTES } from '@torisetsu/contract/routes';
import type { ErrorResponse } from '@torisetsu/contract/system';
import type { VaultKeyWrapsResponse } from '@torisetsu/contract/vault';
import { Hono } from 'hono';
import { hasState, type Session } from '../../identity/index.ts';
import type { VaultStore } from '../application/ports.ts';

/** app/ のミドルウェアが、要求ごとに入れておくもの */
export interface VaultVariables {
  vaults: VaultStore;
  session: Session | undefined;
}

/** `/api/vault` の下に置く */
export function vaultRoutes() {
  const routes = new Hono<{ Variables: VaultVariables }>();

  routes.get(VAULT_ROUTES.keyWraps.path, async (c) => {
    const { session, vaults } = c.var;
    if (!session) return c.json<ErrorResponse>({ error: 'unauthenticated' }, 401);
    if (!hasState(session, 'key-pending', 'open')) {
      return c.json<ErrorResponse>({ error: 'forbidden' }, 403);
    }
    return c.json<VaultKeyWrapsResponse>({ vaults: await vaults.listKeyWraps(session.accountId) });
  });

  return routes;
}
