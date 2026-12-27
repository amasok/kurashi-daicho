import { type EmailAddress, parseEmailAddress } from '@torisetsu/domain/identity';
import type { AllowedBy, Device, EncryptedEmail, IdentityDependencies } from './ports.ts';
import {
  type IssuedSession,
  issueOpenSession,
  type KeyPendingSession,
  type OpenSession,
  type RegistrationSession,
} from './session.ts';
import { hashOf } from './unlock.ts';

/** 端末で作った、新しいアカウント */
export interface NewAccount {
  /** 端末が作った、この登録の ID。送り直しを見分ける */
  readonly registrationId: string;
  readonly accountId: string;
  readonly authKey: string;
  readonly recoveryKeyWrap: string;
  readonly device: Device | null;
}

/** 確かめ終わり、あとは書くだけの登録。作り直しでは、鍵待ちのセッションから登録する */
export interface PreparedRegistration<
  VerifiedBy extends RegistrationSession | KeyPendingSession =
    RegistrationSession | KeyPendingSession,
> {
  readonly registrationId: string;
  readonly accountId: string;
  readonly emailHmac: string;
  readonly email: EncryptedEmail;
  readonly authKeyHash: string;
  readonly recoveryKeyWrap: string;
  readonly device: Device | null;
  readonly createdAt: number;
  /** アドレスを確かめたセッション。続いていることを、書く文の条件でも確かめる */
  readonly verifiedBy: VerifiedBy;
  /** 登録と一緒に始めるセッション */
  readonly issued: IssuedSession<OpenSession>;
}

/** はじめての登録。許されたままなことも、書く文の条件で確かめる */
export interface AllowedRegistration extends PreparedRegistration<RegistrationSession> {
  readonly allowedBy: AllowedBy;
}

/** コードで確かめたアドレスと違うか、許可リストにないときは undefined を返す */
export async function prepareRegistration(
  deps: Pick<IdentityDependencies, 'allowedPeople' | 'protector' | 'now'>,
  session: RegistrationSession,
  input: NewAccount & { email: string },
): Promise<AllowedRegistration | undefined> {
  const email = parseEmailAddress(input.email);
  if (email === undefined) return undefined;
  if ((await deps.protector.lookupHmac(email)) !== session.emailHmac) return undefined;
  const allowedBy = await deps.allowedPeople.find(session.emailHmac);
  return allowedBy && { ...(await prepare(deps, session, input, email)), allowedBy };
}

/** 許可リストを確かめ終わったアドレスで、書く内容を組み立てる */
export async function prepare<VerifiedBy extends RegistrationSession | KeyPendingSession>(
  deps: Pick<IdentityDependencies, 'protector' | 'now'>,
  verifiedBy: VerifiedBy,
  input: NewAccount,
  email: EmailAddress,
): Promise<PreparedRegistration<VerifiedBy>> {
  const now = deps.now();
  return {
    registrationId: input.registrationId,
    accountId: input.accountId,
    emailHmac: await deps.protector.lookupHmac(email),
    email: await deps.protector.encrypt(email, input.accountId),
    authKeyHash: await hashOf(input.authKey),
    recoveryKeyWrap: input.recoveryKeyWrap,
    device: input.device,
    createdAt: now,
    verifiedBy,
    issued: await issueOpenSession(
      input.accountId,
      input.device?.id ?? null,
      { verifiedBy: 'email-code', emailVerifiedAt: verifiedBy.emailVerifiedAt },
      now,
    ),
  };
}

/**
 * 書けなかった登録を見直す。前の要求で登録できていて応答だけが届かなかったのなら、
 * 新しいセッションを始めて成功にする。
 */
export async function resumeRegistration(
  deps: Pick<IdentityDependencies, 'accounts' | 'devices' | 'sessions' | 'now'>,
  registration: PreparedRegistration,
): Promise<'resumed' | 'already-registered' | 'not-registered'> {
  const account = await deps.accounts.findByEmail(registration.emailHmac, deps.now());
  if (!account) return 'not-registered';
  const same =
    !account.disabled &&
    !account.detached &&
    account.id === registration.accountId &&
    account.registrationId === registration.registrationId &&
    account.authKeyHash === registration.authKeyHash &&
    (await hasSameDevice(deps, registration));
  if (!same) return 'already-registered';
  // アドレスを確かめたセッションは、期限まで残す。この応答も届かないことがあるため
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
