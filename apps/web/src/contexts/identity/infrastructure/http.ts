import { type Url } from '@torisetsu/contract/routes';
import { type ErrorResponse, errorResponseSchema } from '@torisetsu/contract/system';
import { ApiError, type ApiErrorCode } from '../application/ports.ts';

const TIMEOUT = 15_000;
/** ファイルの断片 (4 MiB) を、遅い回線でも送り終えられる長さ */
const CHUNK_TIMEOUT = 5 * 60_000;

/** サーバーがよそから取ってくるのを待つ長さ。サーバーは 5 分で切る */
const FETCH_TIMEOUT = 6 * 60_000;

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
  already_listed: 'already-listed',
  people_limit_reached: 'people-full',
  person_in_use: 'person-in-use',
  not_waiting: 'not-waiting',
};

export interface TimedBody {
  readonly body: unknown;
  readonly answeredAt: number | null;
}

export interface Http {
  readonly get: (path: Url<'GET'>) => Promise<unknown>;
  /** `answeredAt` は、応答を返したときの、サーバーの時計での日時 (ミリ秒)。分からなければ null */
  readonly getWithTime: (path: Url<'GET'>) => Promise<TimedBody>;
  readonly post: (path: Url<'POST'>, body?: object) => Promise<unknown>;
  readonly put: (path: Url<'PUT'>, body: object) => Promise<unknown>;
  readonly patch: (path: Url<'PATCH'>, body: object) => Promise<unknown>;
  readonly delete: (path: Url<'DELETE'>, body?: object) => Promise<unknown>;
  /** 中身の分からないバイト列を受け取る。`bytes` と大きさが違えば失敗にする */
  readonly getBytes: (path: Url<'GET'>, bytes: number) => Promise<Uint8Array<ArrayBuffer>>;
  /**
   * 送った後に、大きさが先に分からないバイト列を受け取る
   * @param limit これより大きければ失敗にする
   * @returns 始まった応答が、途中で切れたら null
   */
  readonly postForBytes: (
    path: Url<'POST'>,
    body: object,
    limit: number,
    signal: AbortSignal,
  ) => Promise<Uint8Array<ArrayBuffer> | null>;
  readonly putBytes: (path: Url<'PUT'>, body: Uint8Array<ArrayBuffer>) => Promise<unknown>;
}

/**
 * 自分の API を呼ぶ。送った値や応答の中身は、例外に入れない
 * @param toError 失敗の理由から、呼んだ側の例外を作る。`body` は、決まった形でなかった応答の中身
 */
export function httpClient(
  toError: ToError = (failure) => new ApiError(CODES[failure] ?? 'trouble'),
): Http {
  const sendJson =
    (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE') =>
    (path: string, body: object = {}) =>
      sendText(toError, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
  return {
    get: (path) => sendText(toError, path, {}),
    getWithTime: async (path) => {
      const { text, date } = await send(toError, path, {}, async (response) => ({
        text: await response.text(),
        date: Date.parse(response.headers.get('Date') ?? ''),
      }));
      return { body: parseBody(toError, text), answeredAt: Number.isNaN(date) ? null : date };
    },
    post: sendJson('POST'),
    put: sendJson('PUT'),
    patch: sendJson('PATCH'),
    delete: sendJson('DELETE'),
    getBytes: async (path, bytes) => {
      const signal = AbortSignal.timeout(CHUNK_TIMEOUT);
      const body = await send(toError, path, { signal }, (response) => response.arrayBuffer());
      if (body.byteLength !== bytes) throw toError('unexpected_response');
      return new Uint8Array(body);
    },
    postForBytes: async (path, body, limit, signal) => {
      const init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT)]),
      };
      const received = await send(toError, path, init, (response) => readBytes(response, limit));
      if (received === 'unexpected') throw toError('unexpected_response');
      return received;
    },
    putBytes: (path, body) =>
      sendText(toError, path, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body,
        signal: AbortSignal.timeout(CHUNK_TIMEOUT),
      }),
  };
}

type ToError = (failure: HttpFailure, body?: unknown) => Error;

async function sendText(toError: ToError, path: string, init: RequestInit): Promise<unknown> {
  return parseBody(toError, await send(toError, path, init, (response) => response.text()));
}

function parseBody(toError: ToError, text: string): unknown {
  if (text === '') return undefined;
  // API の代わりに、画面や接続業者のページが 200 で返ることがある。済んだことにしない
  const parsed = parseJson(text);
  if (parsed === undefined) throw toError('unexpected_response');
  return parsed;
}

async function send<Body>(
  toError: ToError,
  path: string,
  init: RequestInit,
  read: (response: Response) => Promise<Body>,
): Promise<Body> {
  let response: Response;
  let failure: string;
  try {
    response = await fetch(path, {
      signal: AbortSignal.timeout(TIMEOUT),
      ...init,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
    });
    if (response.ok) return await read(response);
    failure = await response.text();
  } catch {
    throw toError('unreachable');
  }
  const body = parseJson(failure);
  throw toError(failureOf(response.status, body), body);
}

/** 画面や接続業者のページが 200 で返ったときは、`unexpected`。長さが違えば、途中で切れている */
async function readBytes(
  response: Response,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | 'unexpected' | null> {
  const { headers } = response;
  const length = headers.get('Content-Length');
  if (headers.get('Content-Type') !== 'application/octet-stream' || Number(length) > limit) {
    await response.body?.cancel();
    return 'unexpected';
  }
  const bytes = await response.arrayBuffer().catch(() => null);
  if (!bytes || (length !== null && bytes.byteLength !== Number(length))) return null;
  return bytes.byteLength > limit ? 'unexpected' : new Uint8Array(bytes);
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
