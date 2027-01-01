import type { ErrorResponse } from '@torisetsu/contract/system';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { NotChanged } from '../application/key-change.ts';
import { alertOperator, sendNotice } from '../application/notice.ts';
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
  sendAfterResponse(c, [notice]);
  return c.body(null, 204);
}

/** `respondToChange` と同じで、1 日の回数に上限のあるもの。変えるものがなければ、成功にする */
export function respondToLimitedChange<E extends IdentityEnv>(
  c: Context<E>,
  changed: Notice | NotChanged,
) {
  switch (changed) {
    case 'daily-limit':
      return refuseForToday(c);
    case 'unchanged':
      return c.body(null, 204);
    case 'refused':
      return respondToChange(c, undefined);
    default:
      return respondToChange(c, changed);
  }
}

/** 書き終えた知らせを、応答の後に送る */
export function sendAfterResponse<E extends IdentityEnv>(
  c: Context<E>,
  notices: readonly Notice[],
) {
  const { identity, reportMailFailure }: IdentityVariables = c.var;
  for (const notice of notices) {
    c.executionCtx.waitUntil(
      afterResponse(() => sendNotice(identity, notice)).catch(reportMailFailure),
    );
  }
}

/** コードの間違いが続いたことを、応答の後に運営者に知らせる関数。応答からは、呼んだかどうかが分からない */
export function alarmAfterResponse<E extends IdentityEnv>(c: Context<E>): () => void {
  const { identity, reportMailFailure }: IdentityVariables = c.var;
  return () => {
    c.executionCtx.waitUntil(afterResponse(() => alertOperator(identity)).catch(reportMailFailure));
  };
}

/** セッションがなければ 401、あっても状態が合わなければ 403 */
export function refuseSession<E extends IdentityEnv>(c: Context<E>) {
  return c.var.session === undefined ? fail(c, 401, 'unauthenticated') : fail(c, 403, 'forbidden');
}

/** 1 日の数に達した。だれでも書ける API では、だれの要求でも同じ応答にする */
export function refuseForToday<E extends IdentityEnv>(c: Context<E>) {
  return fail(c, 429, 'daily_limit_reached');
}
