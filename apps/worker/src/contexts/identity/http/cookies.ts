import { EMAIL_CODE } from '@torisetsu/domain/identity';
import type { SessionResponse } from '@torisetsu/contract/identity';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { IdentityDependencies } from '../application/ports.ts';
import type { IssuedSession, Session } from '../application/session.ts';
import type { IdentityEnv } from './env.ts';

// `__Host-` は、Secure で、ほかのサブドメインから置けない Cookie だけに付けられる
const SESSION = '__Host-torisetsu-session';
const EMAIL_CODE_REQUEST = '__Host-torisetsu-email-code';
const OPTIONS = { path: '/', secure: true, httpOnly: true, sameSite: 'Strict' } as const;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const sessionToken = (c: Context) => read(c, SESSION);
export const emailCodeCookie = (c: Context) => read(c, EMAIL_CODE_REQUEST);

export function setEmailCodeCookie(c: Context, value: string) {
  setCookie(c, EMAIL_CODE_REQUEST, value, { ...OPTIONS, maxAge: EMAIL_CODE.lifetime / 1000 });
}

export function clearEmailCodeCookie(c: Context) {
  deleteCookie(c, EMAIL_CODE_REQUEST, OPTIONS);
}

export function clearSessionCookie(c: Context) {
  deleteCookie(c, SESSION, OPTIONS);
}

/** 新しいセッションの Cookie を付けて応答する */
export function respondWithIssued<E extends IdentityEnv>(
  c: Context<E>,
  { token, session }: IssuedSession,
) {
  const { now }: IdentityDependencies = c.var.identity;
  // 覚えない端末では、ブラウザを閉じると消える Cookie にする
  const untilClosed = session.state === 'open' && session.deviceId === null;
  const maxAge = Math.floor((session.expiresAt - now()) / 1000);
  setCookie(c, SESSION, token, untilClosed ? OPTIONS : { ...OPTIONS, maxAge });
  return c.json<SessionResponse>(toResponse(session));
}

export function toResponse(session: Session): SessionResponse {
  const { state, expiresAt } = session;
  switch (state) {
    case 'registration':
      return { state, expiresAt };
    case 'key-pending':
      return { state, sessionId: session.id, accountId: session.accountId, expiresAt };
    case 'open':
      return {
        state,
        sessionId: session.id,
        accountId: session.accountId,
        deviceId: session.deviceId,
        expiresAt,
      };
  }
}

function read(c: Context, name: string): string | undefined {
  const value = getCookie(c, name);
  return value !== undefined && TOKEN.test(value) ? value : undefined;
}
