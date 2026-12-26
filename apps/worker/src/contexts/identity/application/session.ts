import { SESSION_LIFETIME, type SessionState } from '@torisetsu/domain/identity';
import { hashToken, randomToken } from './encoding.ts';
import { newNotice } from './notice.ts';
import type { IdentityDependencies, Notice } from './ports.ts';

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
  readonly emailVerifiedAt: number | null;
}

/**
 * だれかを確かめた手段。鍵を開いても引き継ぐ。作り直しの申し込みと確定、付け戻しは、
 * メールのコードで入ったときだけできる
 */
export type VerifiedBy = 'email-code' | 'passkey';

interface Verification {
  readonly verifiedBy: VerifiedBy;
  /** メールのコードで入った日時。パスキーで入ったときと、1 つ前のコードが作ったセッションでは null */
  readonly emailVerifiedAt: number | null;
}

export interface KeyPendingSession extends SessionBase, Verification {
  readonly state: 'key-pending';
  readonly accountId: string;
}

export interface OpenSession extends SessionBase, Verification {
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

/**
 * セッションを確かめる。鍵を開いた人が使っているアカウントの作り直しは、ここで取り消す。
 * 「開いた」要求のすべてに効かせるため、API の入口からだけ呼ぶ。取り消せなければ要求も失敗させる。
 */
export async function authenticate(
  { sessions, resets, now }: Pick<IdentityDependencies, 'sessions' | 'resets' | 'now'>,
  token: string | undefined,
): Promise<{ session?: Session; notice?: Notice }> {
  if (token === undefined) return {};
  const at = now();
  const found = await sessions.find(await hashToken(token), at);
  if (!found) return {};
  const { session, resetPending } = found;
  if (session.state !== 'open' || !resetPending) return { session };
  const notice = newNotice('reset-cancelled', session.accountId, at);
  return (await resets.cancel(notice)) ? { session, notice } : { session };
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
  return { token, session: { ...base, state: 'registration', emailHmac, emailVerifiedAt: now } };
}

export async function issueKeyPendingSession(
  accountId: string,
  verifiedBy: VerifiedBy,
  now: number,
): Promise<IssuedSession<KeyPendingSession>> {
  const { token, base } = await issue(now + SESSION_LIFETIME.keyPending);
  const emailVerifiedAt = verifiedBy === 'email-code' ? now : null;
  return {
    token,
    session: { ...base, state: 'key-pending', accountId, verifiedBy, emailVerifiedAt },
  };
}

export async function issueOpenSession(
  accountId: string,
  deviceId: string | null,
  { verifiedBy, emailVerifiedAt }: Verification,
  now: number,
): Promise<IssuedSession<OpenSession>> {
  const lifetime =
    deviceId === null
      ? SESSION_LIFETIME.openOnOtherDevice
      : SESSION_LIFETIME.openOnRememberedDevice;
  const { token, base } = await issue(now + lifetime);
  return {
    token,
    session: { ...base, state: 'open', accountId, deviceId, verifiedBy, emailVerifiedAt },
  };
}

async function issue(expiresAt: number): Promise<{ token: string; base: SessionBase }> {
  const token = randomToken();
  return {
    token,
    base: { id: crypto.randomUUID(), tokenHash: await hashToken(token), expiresAt },
  };
}
