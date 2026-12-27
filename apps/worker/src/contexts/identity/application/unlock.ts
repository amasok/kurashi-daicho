import { hashAuthKey, toAuthKey, verifyDeviceProof } from '@torisetsu/crypto';
import { issueAnonymousChallenge, issueChallenge } from './challenge.ts';
import { fromBase64Url, toBase64Url } from './encoding.ts';
import { newNotice } from './notice.ts';
import type { Device, IdentityDependencies, Notice, OpenProof } from './ports.ts';
import {
  type IssuedSession,
  issueOpenSession,
  type KeyPendingSession,
  type OpenSession,
} from './session.ts';

export interface SignedChallenge {
  readonly deviceId: string;
  readonly challenge: string;
  readonly signature: string;
}

/** 書ける数に達していたら、何も書かずに undefined を返す。パスキーと復旧キーでは、まだ開ける */
export async function issueUnlockChallenge(
  deps: Pick<IdentityDependencies, 'challenges' | 'ownWrites' | 'now'>,
  session: KeyPendingSession,
): Promise<string | undefined> {
  const { ownWrites, now } = deps;
  if (!(await ownWrites.reservePending(session, 'unlock-challenge', now()))) return undefined;
  return issueChallenge(deps, { purpose: 'unlock', sessionId: session.id });
}

/** 開いたセッションと、本人に送る知らせ */
export interface Unlocked {
  readonly issued: IssuedSession<OpenSession>;
  readonly notices: readonly Notice[];
}

/** 覚えた端末の署名で開く */
export async function unlockWithDevice(
  deps: Pick<IdentityDependencies, 'challenges' | 'devices' | 'sessions' | 'now'>,
  session: KeyPendingSession,
  { deviceId, challenge, signature }: SignedChallenge,
): Promise<Unlocked | undefined> {
  const use = { purpose: 'unlock', sessionId: session.id } as const;
  if (!(await deps.challenges.consume(challenge, use, deps.now()))) return undefined;
  const device = await deps.devices.find(session.accountId, deviceId);
  if (!device || device.removed) return undefined;
  const statement = {
    purpose: 'unlock',
    account: session.accountId,
    device: deviceId,
    session: session.id,
    challenge: fromBase64Url(challenge),
  } as const;
  const { publicKey } = device;
  if (!(await verifyDeviceProof(fromBase64Url(publicKey), statement, fromBase64Url(signature)))) {
    return undefined;
  }
  return open(deps, session, deviceId, { kind: 'device', deviceId, publicKey });
}

/** 復旧キーなどで AK を開いた後に、authKey を示して開く。覚える端末は、ここで登録する */
export async function unlockWithAuthKey(
  deps: Pick<IdentityDependencies, 'sessions' | 'now'>,
  session: KeyPendingSession,
  input: { authKey: string; device: Device | null; cancelWithdrawal?: true | undefined },
): Promise<Unlocked | undefined> {
  return open(deps, session, input.device?.id ?? null, {
    kind: 'auth-key',
    authKeyHash: await hashOf(input.authKey),
    device: input.device,
    cancelWithdrawal: input.cancelWithdrawal ?? false,
  });
}

/** authKey の、サーバーに置く形 */
export async function hashOf(authKey: string): Promise<string> {
  return toBase64Url(await hashAuthKey(toAuthKey(fromBase64Url(authKey))));
}

async function open(
  { sessions, now }: Pick<IdentityDependencies, 'sessions' | 'now'>,
  pending: KeyPendingSession,
  deviceId: string | null,
  proof: OpenProof,
): Promise<Unlocked | undefined> {
  const at = now();
  const { accountId } = pending;
  const issued = await issueOpenSession(accountId, deviceId, pending, at);
  const notices = await sessions.open(
    issued.session,
    pending,
    proof,
    {
      deviceAdded: newNotice('device-added', accountId, at),
      resetCancelled: newNotice('reset-cancelled', accountId, at),
      withdrawalCancelled: newNotice('withdrawal-cancelled', accountId, at),
    },
    at,
  );
  return notices && { issued, notices };
}

/** セッションが切れた後にも使うので、だれでも受け取れる */
export function issueDeviceStatusChallenge(
  deps: Pick<IdentityDependencies, 'anonymousWrites' | 'challenges' | 'now'>,
): Promise<string | undefined> {
  return issueAnonymousChallenge(deps, 'device-status');
}

/** 端末が外されたか。端末を知らない・署名が合わないときは undefined で、外されたとは区別する */
export async function deviceStatus(
  deps: Pick<IdentityDependencies, 'challenges' | 'devices' | 'now'>,
  { accountId, deviceId, challenge, signature }: SignedChallenge & { accountId: string },
): Promise<'active' | 'removed' | undefined> {
  if (!(await deps.challenges.consume(challenge, { purpose: 'device-status' }, deps.now()))) {
    return undefined;
  }
  const device = await deps.devices.find(accountId, deviceId);
  if (!device) return undefined;
  const verified = await verifyDeviceProof(
    fromBase64Url(device.publicKey),
    {
      purpose: 'device-status',
      account: accountId,
      device: deviceId,
      challenge: fromBase64Url(challenge),
    },
    fromBase64Url(signature),
  );
  if (!verified) return undefined;
  return device.removed ? 'removed' : 'active';
}
