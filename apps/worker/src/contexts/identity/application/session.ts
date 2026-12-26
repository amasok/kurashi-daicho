import { SESSION_LIFETIME, type SessionState } from '@torisetsu/domain/identity';
import { hashToken, randomToken } from './encoding.ts';
import type { IdentityDependencies } from './ports.ts';

interface SessionBase {
  /** トークンとは無関係の乱数。端末の署名の対象に入れる */
  readonly id: string;
  readonly tokenHash: string;
  readonly expiresAt: number;
}

export interface RegistrationSession extends SessionBase {
  readonly state: 'registration';
  /** コードで確かめたアドレス */
  readonly emailHmac: string;
}

export interface KeyPendingSession extends SessionBase {
  readonly state: 'key-pending';
  readonly accountId: string;
}

export interface OpenSession extends SessionBase {
  readonly state: 'open';
  readonly accountId: string;
  /** 覚えない端末では null */
  readonly deviceId: string | null;
}

export type Session = RegistrationSession | KeyPendingSession | OpenSession;

/** 新しく始めたセッション。トークンを返すのは、始めたときの 1 回だけ */
export interface IssuedSession<S extends Session = Session> {
  readonly token: string;
  readonly session: S;
}

export function hasState<State extends SessionState>(
  session: Session | undefined,
  ...states: State[]
): session is Extract<Session, { state: State }> {
  return session !== undefined && (states as SessionState[]).includes(session.state);
}

export async function authenticate(
  { sessions, now }: Pick<IdentityDependencies, 'sessions' | 'now'>,
  token: string | undefined,
): Promise<Session | undefined> {
  return token === undefined ? undefined : sessions.find(await hashToken(token), now());
}

export async function logOut(
  { sessions }: Pick<IdentityDependencies, 'sessions'>,
  token: string | undefined,
): Promise<void> {
  if (token !== undefined) await sessions.end(await hashToken(token));
}

export async function issueRegistrationSession(
  emailHmac: string,
  now: number,
): Promise<IssuedSession<RegistrationSession>> {
  const { token, base } = await issue(now + SESSION_LIFETIME.registration);
  return { token, session: { ...base, state: 'registration', emailHmac } };
}

export async function issueKeyPendingSession(
  accountId: string,
  now: number,
): Promise<IssuedSession<KeyPendingSession>> {
  const { token, base } = await issue(now + SESSION_LIFETIME.keyPending);
  return { token, session: { ...base, state: 'key-pending', accountId } };
}

export async function issueOpenSession(
  accountId: string,
  deviceId: string | null,
  now: number,
): Promise<IssuedSession<OpenSession>> {
  const lifetime =
    deviceId === null
      ? SESSION_LIFETIME.openOnOtherDevice
      : SESSION_LIFETIME.openOnRememberedDevice;
  const { token, base } = await issue(now + lifetime);
  return { token, session: { ...base, state: 'open', accountId, deviceId } };
}

async function issue(expiresAt: number): Promise<{ token: string; base: SessionBase }> {
  const token = randomToken();
  return {
    token,
    base: { id: crypto.randomUUID(), tokenHash: await hashToken(token), expiresAt },
  };
}
