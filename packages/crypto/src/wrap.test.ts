import { describe, expect, it } from 'vitest';
import { hashAuthKey, verifyAuthKey } from './auth-key.ts';
import {
  deriveAuthKey,
  wrappingKeyFromAccountKey,
  wrappingKeyFromAgentToken,
  wrappingKeyFromPrf,
  wrappingKeyFromRecoveryKey,
} from './derive.ts';
import { generateDeviceKeyPair, signDeviceProof, verifyDeviceProof } from './device-proof.ts';
import { CryptoError } from './error.ts';
import { formatRecoveryKey } from './recovery-key.ts';
import {
  type AccountKey,
  type AgentToken,
  type AuthKey,
  type RecoveryKey,
  toPrfOutput,
  type VaultKey,
} from './secrets.ts';
import { flip, hex, sequence, toHex } from './test-support.ts';
import { additionalData, unwrapSecret, type WrapContext, wrapSecret } from './wrap.ts';

const context: WrapContext = { account: 'account-1', target: 'target-1', version: 1 };
const secret = sequence(32, 0x40);
const accountKey = secret as AccountKey;
const vaultKey = secret as VaultKey;

const passkeyKey = () => wrappingKeyFromPrf(toPrfOutput(sequence(32)));
const recoveryKey = () => wrappingKeyFromRecoveryKey(sequence(16) as RecoveryKey);
const agentKey = () => wrappingKeyFromAgentToken(sequence(32) as AgentToken);
const vaultWrappingKey = () => wrappingKeyFromAccountKey(sequence(32) as AccountKey);

describe('既知の値', () => {
  // 別の実装 (Python と Node.js の OpenSSL) で作った包み。IV は a5 を 12 個
  it.each([
    {
      derive: passkeyKey,
      wrapped:
        '01a5a5a5a5a5a5a5a5a5a5a5a545bba9d1e749188c6358db24d69eea328ed215d11156523b586c800773369ab394b89edad6aa70e71f211fe73a323f0d',
    },
    {
      derive: recoveryKey,
      wrapped:
        '01a5a5a5a5a5a5a5a5a5a5a5a5234e01ce8ca5c3ca8434dd66139260e3a2588d1a02492f5d02cd15a025bf8d2422e038552f94ad1644df9049bbf2e590',
    },
    {
      derive: vaultWrappingKey,
      wrapped:
        '01a5a5a5a5a5a5a5a5a5a5a5a59315208e990589d7fded17cb9bda9ea190318caf62ef6263e7313a5d4d08ecac17220cd2578cad7e15cc779a69a3fa96',
    },
    {
      derive: agentKey,
      wrapped:
        '01a5a5a5a5a5a5a5a5a5a5a5a52209c1ad293df9202479825fc5faa07b0a82a2f24c9335ae7bd2b8365ab811bd52c14f22d449412c2b26908f0b1f2b81',
    },
  ])('前に作った包みを開ける', async ({ derive, wrapped }) => {
    expect(toHex(await unwrapSecret(await derive(), context, hex(wrapped)))).toBe(toHex(secret));
  });

  it('追加の認証データの形が変わらない', () => {
    expect(toHex(additionalData('vault', context))).toBe(
      '00000012746f726973657473752f6b65792d777261700000000400000001' +
        '000000096163636f756e742d31000000057661756c74000000087461726765742d310000000400000001',
    );
  });
});

describe('包む', () => {
  it('包んで開くと元に戻り、長さは 61 バイト', async () => {
    const key = await passkeyKey();
    const wrapped = await wrapSecret(key, context, accountKey);
    expect(wrapped).toHaveLength(61);
    expect(wrapped[0]).toBe(1);
    expect(toHex(await unwrapSecret(key, context, wrapped))).toBe(toHex(accountKey));
  });

  it('同じものを包んでも、IV は毎回違う', async () => {
    const key = await vaultWrappingKey();
    const ivs = await Promise.all(
      Array.from({ length: 50 }, async () =>
        toHex((await wrapSecret(key, context, vaultKey)).slice(1, 13)),
      ),
    );
    expect(new Set(ivs).size).toBe(50);
  });

  it.each([0, 16, 31, 33])('%i バイトの鍵は包まない', async (length) => {
    await expect(
      wrapSecret(await vaultWrappingKey(), context, sequence(length) as VaultKey),
    ).rejects.toThrow('invalid-input');
  });

  it.each([
    { ...context, account: '' },
    { ...context, target: '' },
    { ...context, version: 0 },
    { ...context, version: 1.5 },
    { ...context, version: 2 ** 32 },
  ])('あいまいな対象 %o を断る', async (invalid) => {
    const key = await vaultWrappingKey();
    await expect(wrapSecret(key, invalid, vaultKey)).rejects.toThrow('invalid-input');
  });

  it('種類の違う鍵は、型で断る', () => {
    const misuse = async () => [
      // @ts-expect-error AK を包む鍵で VK は包めない
      await wrapSecret(await passkeyKey(), context, vaultKey),
      // @ts-expect-error トークンから導いた鍵で AK は包めない
      await wrapSecret(await agentKey(), context, accountKey),
      // @ts-expect-error VK を包む鍵で AK は包めない
      await wrapSecret(await vaultWrappingKey(), context, accountKey),
    ];
    expect(misuse).toBeTypeOf('function');
  });
});

describe('大きいバッファの一部', () => {
  /** 前後に別のバイトがあるバッファの、まん中を指す形にする */
  const inside = (bytes: Uint8Array) => {
    const buffer = new Uint8Array(bytes.length + 14).fill(0xee);
    buffer.set(bytes, 7);
    return buffer.subarray(7, 7 + bytes.length);
  };

  it('導出・包み・authKey・署名の確かめが、その範囲だけを使う', async () => {
    const account = inside(sequence(32)) as AccountKey;
    const key = await wrappingKeyFromAccountKey(account);
    const wrapped = await wrapSecret(await vaultWrappingKey(), context, vaultKey);
    expect(toHex(await unwrapSecret(key, context, inside(wrapped)))).toBe(toHex(vaultKey));
    const rewrapped = await wrapSecret(key, context, inside(vaultKey) as VaultKey);
    expect(toHex(await unwrapSecret(key, context, rewrapped))).toBe(toHex(vaultKey));

    const authKey = await deriveAuthKey(sequence(32) as AccountKey);
    const hash = await hashAuthKey(authKey);
    expect(await verifyAuthKey(inside(authKey) as AuthKey, inside(hash))).toBe(true);

    const { privateKey, publicKey } = await generateDeviceKeyPair();
    const statement = {
      purpose: 'unlock',
      account: 'account-1',
      device: 'device-1',
      session: 'session-1',
      challenge: sequence(16),
    } as const;
    const signature = await signDeviceProof(privateKey, {
      ...statement,
      challenge: inside(statement.challenge),
    });
    expect(await verifyDeviceProof(inside(publicKey), statement, inside(signature))).toBe(true);

    const recovery = sequence(16) as RecoveryKey;
    expect(await formatRecoveryKey(inside(recovery) as RecoveryKey)).toBe(
      await formatRecoveryKey(recovery),
    );
  });
});

describe('開く', () => {
  it.each([
    ['アカウント', { ...context, account: 'account-2' }],
    ['対象', { ...context, target: 'target-2' }],
    ['鍵の版', { ...context, version: 2 }],
    ['項目の切れ目', { ...context, account: 'account-', target: '1target-1' }],
  ])('%s だけが違う包みを断る', async (_, other) => {
    const key = await vaultWrappingKey();
    const wrapped = await wrapSecret(key, context, vaultKey);
    await expect(unwrapSecret(key, other, wrapped)).rejects.toThrow('decryption-failed');
  });

  it('鍵が同じでも、種類だけが違う包みを断る', async () => {
    const key = await passkeyKey();
    const wrapped = await wrapSecret(key, context, accountKey);
    const other = { kind: 'recovery', key: key.key } as const;
    await expect(unwrapSecret(other, context, wrapped)).rejects.toThrow('decryption-failed');
  });

  it('別の鍵では開けない', async () => {
    const wrapped = await wrapSecret(await passkeyKey(), context, accountKey);
    const other = await wrappingKeyFromPrf(toPrfOutput(sequence(32, 1)));
    await expect(unwrapSecret(other, context, wrapped)).rejects.toThrow('decryption-failed');
  });

  it('どの 1 バイトを変えても断る', async () => {
    const key = await vaultWrappingKey();
    const wrapped = await wrapSecret(key, context, vaultKey);
    for (let index = 0; index < wrapped.length; index++) {
      await expect(unwrapSecret(key, context, flip(wrapped, index))).rejects.toThrow(
        index === 0 ? 'unsupported-format' : 'decryption-failed',
      );
    }
  });

  it('どこで切り詰めても、後ろに足しても断る', async () => {
    const key = await vaultWrappingKey();
    const wrapped = await wrapSecret(key, context, vaultKey);
    for (let length = 0; length < wrapped.length; length++) {
      await expect(unwrapSecret(key, context, wrapped.slice(0, length))).rejects.toThrow(
        'invalid-input',
      );
    }
    await expect(unwrapSecret(key, context, Uint8Array.from([...wrapped, 0]))).rejects.toThrow(
      'invalid-input',
    );
  });

  it.each([0, 2, 255])('知らない形式の版 %i を断る', async (version) => {
    const key = await vaultWrappingKey();
    const wrapped = await wrapSecret(key, context, vaultKey);
    wrapped[0] = version;
    await expect(unwrapSecret(key, context, wrapped)).rejects.toThrow('unsupported-format');
  });

  it('失敗のエラーは種類だけで、鍵や元の例外を持たない', async () => {
    const key = await vaultWrappingKey();
    const wrapped = await wrapSecret(key, context, vaultKey);
    const error: unknown = await unwrapSecret(key, context, flip(wrapped, 60)).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(CryptoError);
    expect(error).toMatchObject({ code: 'decryption-failed', message: 'decryption-failed' });
    expect((error as CryptoError).cause).toBeUndefined();
  });
});
