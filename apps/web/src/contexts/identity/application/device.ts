import { generateDeviceKeyPair, signDeviceProof } from '@torisetsu/crypto';
import type { OpenedVault } from '../../vault/index.ts';
import {
  ApiError,
  type DeviceProof,
  type DeviceStatus,
  type IdentityApi,
  type KeyPendingSession,
  type NewDevice,
  type OpenSession,
  type RememberedDevice,
  type Session,
} from './ports.ts';

/** この端末を覚えるための鍵を作る */
export async function createDevice(
  accountId: string,
  vaults: readonly OpenedVault[],
): Promise<{ remembered: RememberedDevice; request: NewDevice }> {
  const deviceId = crypto.randomUUID();
  const { privateKey, publicKey } = await generateDeviceKeyPair();
  return {
    remembered: { accountId, deviceId, privateKey, vaults },
    request: { id: deviceId, publicKey },
  };
}

/** 覚えた端末の署名で開く。サーバーが受け付けなければ null */
export async function openWithDevice(
  api: IdentityApi,
  { accountId, deviceId, privateKey }: RememberedDevice,
  session: KeyPendingSession,
): Promise<OpenSession | null> {
  const challenge = await api.unlockChallenge().catch((error: unknown) => {
    // 今日はもう署名では開けない。パスキーと復旧キーでは開けるので、そちらに進める
    if (error instanceof ApiError && error.code === 'daily-limit') return null;
    throw error;
  });
  if (!challenge) return null;
  const signature = await signDeviceProof(privateKey, {
    purpose: 'unlock',
    account: accountId,
    device: deviceId,
    session: session.sessionId,
    challenge,
  });
  try {
    return openedBy(await api.unlockWithDevice({ deviceId, challenge, signature }), {
      accountId,
      deviceId,
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === 'proof-rejected') return null;
    throw error;
  }
}

/** サーバーが「外された」とはっきり答えたときだけ true。それ以外では、端末のデータを残す */
export async function isRemoved(api: IdentityApi, device: RememberedDevice): Promise<boolean> {
  return (await deviceStatus(api, device))?.status === 'removed';
}

/** 覚えた端末の様子。つながらない・知らない端末・署名が合わない、はどれも null にする */
export async function deviceStatus(
  api: IdentityApi,
  { accountId, deviceId, privateKey }: RememberedDevice,
): Promise<DeviceStatus | null> {
  try {
    const challenge = await api.deviceStatusChallenge();
    const signature = await signDeviceProof(privateKey, {
      purpose: 'device-status',
      account: accountId,
      device: deviceId,
      challenge,
    });
    const proof: DeviceProof = { deviceId, challenge, signature };
    return await api.deviceStatus(accountId, proof);
  } catch {
    return null;
  }
}

/** 頼んだとおりのアカウントと端末で開いたかを確かめる */
export function openedBy(
  session: Session,
  expected: { accountId: string; deviceId: string | null },
): OpenSession {
  if (
    session.state !== 'open' ||
    session.accountId !== expected.accountId ||
    session.deviceId !== expected.deviceId
  ) {
    throw new ApiError('trouble');
  }
  return session;
}
