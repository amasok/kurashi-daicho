import type { ErrorResponse } from '@torisetsu/contract/system';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { sendNotice } from '../application/notice.ts';
import type { IdentityDependencies, Notice } from '../application/ports.ts';
import type { Session } from '../application/session.ts';
import { afterResponse } from './after-response.ts';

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

/** 鍵を変えた結果を返し、変えられたら、応答の後に本人へ知らせる */
export function respondToChange<E extends IdentityEnv>(
  c: Context<E>,
  notice: Notice | undefined,
  refusal: ErrorResponse['error'] = 'proof_rejected',
) {
  if (!notice) return fail(c, 403, refusal);
  const { identity, reportMailFailure }: IdentityVariables = c.var;
  c.executionCtx.waitUntil(
    afterResponse(() => sendNotice(identity, notice)).catch(reportMailFailure),
  );
  return c.body(null, 204);
}

/** セッションがなければ 401、あっても状態が合わなければ 403 */
export function refuseSession<E extends IdentityEnv>(c: Context<E>) {
  return c.var.session === undefined ? fail(c, 401, 'unauthenticated') : fail(c, 403, 'forbidden');
}
