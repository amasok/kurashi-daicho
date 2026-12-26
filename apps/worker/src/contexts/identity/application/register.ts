import { parseEmailAddress } from '@torisetsu/domain/identity';
import type { Device, EncryptedEmail, IdentityDependencies } from './ports.ts';
import {
  type IssuedSession,
  issueOpenSession,
  type OpenSession,
  type RegistrationSession,
} from './session.ts';
import { hashOf } from './unlock.ts';

export interface RegistrationInput {
  /** 端末が作った、この登録の ID。送り直しを見分ける */
  readonly registrationId: string;
  readonly email: string;
  readonly accountId: string;
  readonly authKey: string;
  readonly recoveryKeyWrap: string;
  readonly device: Device | null;
}

/** 確かめ終わり、あとは書くだけの登録 */
export interface PreparedRegistration {
  readonly registrationId: string;
  readonly accountId: string;
  readonly emailHmac: string;
  readonly email: EncryptedEmail;
  readonly authKeyHash: string;
  readonly recoveryKeyWrap: string;
  readonly device: Device | null;
  readonly createdAt: number;
  /** 登録用のセッション。続いていることを、書く文の条件でも確かめる */
  readonly verifiedBy: RegistrationSession;
  /** 登録と一緒に始めるセッション */
  readonly issued: IssuedSession<OpenSession>;
}

/** コードで確かめたアドレスと違うか、許可リストにないときは undefined を返す */
export async function prepareRegistration(
  deps: Pick<IdentityDependencies, 'allowlist' | 'protector' | 'now'>,
  session: RegistrationSession,
  input: RegistrationInput,
): Promise<PreparedRegistration | undefined> {
  const email = parseEmailAddress(input.email);
  if (email === undefined || !deps.allowlist.includes(email)) return undefined;
  if ((await deps.protector.lookupHmac(email)) !== session.emailHmac) return undefined;
  const now = deps.now();
  return {
    registrationId: input.registrationId,
    accountId: input.accountId,
    emailHmac: session.emailHmac,
    email: await deps.protector.encrypt(email, input.accountId),
    authKeyHash: await hashOf(input.authKey),
    recoveryKeyWrap: input.recoveryKeyWrap,
    device: input.device,
    createdAt: now,
    verifiedBy: session,
    issued: await issueOpenSession(input.accountId, input.device?.id ?? null, now),
  };
}

/**
 * 書けなかった登録を見直す。前の要求で登録できていて応答だけが届かなかったのなら、
 * 新しいセッションを始めて成功にする。
 */
export async function resumeRegistration(
  deps: Pick<IdentityDependencies, 'accounts' | 'devices' | 'sessions'>,
  registration: PreparedRegistration,
): Promise<'resumed' | 'already-registered' | 'not-registered'> {
  const account = await deps.accounts.findByEmail(registration.emailHmac);
  if (!account) return 'not-registered';
  const same =
    !account.disabled &&
    account.id === registration.accountId &&
    account.registrationId === registration.registrationId &&
    account.authKeyHash === registration.authKeyHash &&
    (await hasSameDevice(deps, registration));
  if (!same) return 'already-registered';
  // 登録用のセッションは期限まで残す。この応答も届かないことがあるため
  await deps.sessions.start(registration.issued.session, undefined);
  return 'resumed';
}

async function hasSameDevice(
  { devices }: Pick<IdentityDependencies, 'devices'>,
  { accountId, device }: PreparedRegistration,
): Promise<boolean> {
  if (device === null) return !(await devices.hasAny(accountId));
  const stored = await devices.find(accountId, device.id);
  return stored !== undefined && !stored.removed && stored.publicKey === device.publicKey;
}
