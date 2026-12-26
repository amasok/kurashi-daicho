import { type ErrorResponse, errorResponseSchema } from '@torisetsu/contract/system';
import { ApiError, type ApiErrorCode } from '../application/ports.ts';

const TIMEOUT = 15_000;

/** 失敗の理由。サーバーが返したものか、応答を受け取れなかったもの */
export type HttpFailure = ErrorResponse['error'] | 'unreachable' | 'unexpected_response';

const CODES: Partial<Record<HttpFailure, ApiErrorCode>> = {
  unreachable: 'unreachable',
  too_many_requests: 'too-many-requests',
  daily_limit_reached: 'daily-limit',
  not_found: 'closed',
  unauthenticated: 'unauthenticated',
  forbidden: 'forbidden',
  code_rejected: 'code-rejected',
  proof_rejected: 'proof-rejected',
  passkey_rejected: 'passkey-rejected',
  already_registered: 'already-registered',
  reset_refused: 'reset-refused',
};

export interface Http {
  readonly get: (path: string) => Promise<unknown>;
  readonly post: (path: string, body?: object) => Promise<unknown>;
  readonly put: (path: string, body: object) => Promise<unknown>;
}

/**
 * 自分の API を呼ぶ。送った値や応答の中身は、例外に入れない
 * @param toError 失敗の理由から、呼んだ側の例外を作る
 */
export function httpClient(
  toError: (failure: HttpFailure) => Error = (failure) => new ApiError(CODES[failure] ?? 'trouble'),
): Http {
  const sendJson =
    (method: 'POST' | 'PUT') =>
    (path: string, body: object = {}) =>
      send(toError, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
  return {
    get: (path) => send(toError, path, {}),
    post: sendJson('POST'),
    put: sendJson('PUT'),
  };
}

async function send(
  toError: (failure: HttpFailure) => Error,
  path: string,
  init: RequestInit,
): Promise<unknown> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(path, {
      ...init,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT),
    });
    text = await response.text();
  } catch {
    throw toError('unreachable');
  }
  if (!response.ok) throw toError(failureOf(response.status, parseJson(text)));
  if (text === '') return undefined;
  // API の代わりに、画面や接続業者のページが 200 で返ることがある。済んだことにしない
  const parsed = parseJson(text);
  if (parsed === undefined) throw toError('unexpected_response');
  return parsed;
}

function failureOf(status: number, body: unknown): HttpFailure {
  // 画面だけを配っていて、API がないときもここに来る
  if (status === 404) return 'not_found';
  const parsed = errorResponseSchema.safeParse(body);
  return parsed.success ? parsed.data.error : 'unexpected_response';
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
