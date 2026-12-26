import { hashAuthKey, toAuthKey, verifyDeviceProof } from '@torisetsu/crypto';
import { fromBase64Url, randomToken, toBase64Url } from './encoding.ts';
import type { Device, IdentityDependencies, OpenProof } from './ports.ts';
import {
  type IssuedSession,
  issueOpenSession,
  type KeyPendingSession,
  type OpenSession,
} from './session.ts';

const CHALLENGE_LIFETIME = 5 * 60_000;

export interface SignedChallenge {
  readonly deviceId: string;
  readonly challenge: string;
  readonly signature: string;
}

export async function issueUnlockChallenge(
  { challenges, now }: Pick<IdentityDependencies, 'challenges' | 'now'>,
  session: KeyPendingSession,
): Promise<string> {
  const value = randomToken();
  await challenges.add(
    value,
    { purpose: 'unlock', sessionId: session.id },
    now() + CHALLENGE_LIFETIME,
  );
  return value;
}

/** 覚えた端末の署名で開く */
export async function unlockWithDevice(
  deps: Pick<IdentityDependencies, 'challenges' | 'devices' | 'sessions' | 'now'>,
  session: KeyPendingSession,
  { deviceId, challenge, signature }: SignedChallenge,
): Promise<IssuedSession<OpenSession> | undefined> {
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
  input: { authKey: string; device: Device | null },
): Promise<IssuedSession<OpenSession> | undefined> {
  return open(deps, session, input.device?.id ?? null, {
    kind: 'auth-key',
    authKeyHash: await hashOf(input.authKey),
    device: input.device,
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
): Promise<IssuedSession<OpenSession> | undefined> {
  const at = now();
  const issued = await issueOpenSession(pending.accountId, deviceId, at);
  return (await sessions.open(issued.session, pending, proof, at)) ? issued : undefined;
}

/** セッションが切れた後にも使うので、だれでも受け取れる */
export async function issueDeviceStatusChallenge({
  challenges,
  now,
}: Pick<IdentityDependencies, 'challenges' | 'now'>): Promise<string> {
  const value = randomToken();
  await challenges.add(value, { purpose: 'device-status' }, now() + CHALLENGE_LIFETIME);
  return value;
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
