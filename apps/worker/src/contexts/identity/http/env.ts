import type { ErrorResponse } from '@torisetsu/contract/system';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { IdentityDependencies } from '../application/ports.ts';
import type { Session } from '../application/session.ts';

/** app/ のミドルウェアが、要求ごとに入れておくもの */
export interface IdentityVariables {
  identity: IdentityDependencies;
  /** いまの有効なセッション */
  session: Session | undefined;
  /** 応答の後に送ったメールが、送れなかったとき */
  reportMailFailure: () => void;
}

export interface IdentityEnv {
  Variables: IdentityVariables;
}

export function fail<E extends IdentityEnv>(
  c: Context<E>,
  status: ContentfulStatusCode,
  error: ErrorResponse['error'],
) {
  return c.json<ErrorResponse>({ error }, status);
}

/** セッションがなければ 401、あっても状態が合わなければ 403 */
export function refuseSession<E extends IdentityEnv>(c: Context<E>) {
  return c.var.session === undefined ? fail(c, 401, 'unauthenticated') : fail(c, 403, 'forbidden');
}
