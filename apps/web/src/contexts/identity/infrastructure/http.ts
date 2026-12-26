import { errorResponseSchema } from '@torisetsu/contract/system';
import { ApiError, type ApiErrorCode } from '../application/ports.ts';

const TIMEOUT = 15_000;

const CODES: Partial<Record<string, ApiErrorCode>> = {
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
}

/** 自分の API を呼ぶ。失敗はすべて ApiError にし、送った値や応答の中身を例外に入れない */
export function httpClient(): Http {
  return {
    get: (path) => send(path, {}),
    post: (path, body = {}) =>
      send(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
  };
}

async function send(path: string, init: RequestInit): Promise<unknown> {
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
    throw new ApiError('unreachable');
  }
  if (!response.ok) throw new ApiError(errorCode(response.status, parseJson(text)));
  if (text === '') return undefined;
  // API の代わりに、画面や接続業者のページが 200 で返ることがある。済んだことにしない
  const parsed = parseJson(text);
  if (parsed === undefined) throw new ApiError('trouble');
  return parsed;
}

function errorCode(status: number, body: unknown): ApiErrorCode {
  // 画面だけを配っていて、API がないときもここに来る
  if (status === 404) return 'closed';
  const parsed = errorResponseSchema.safeParse(body);
  return (parsed.success && CODES[parsed.data.error]) || 'trouble';
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
