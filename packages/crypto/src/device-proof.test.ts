import { describe, expect, it } from 'vitest';
import {
  type DeviceProofStatement,
  type DeviceStatusStatement,
  encodeStatement,
  generateDeviceKeyPair,
  signDeviceProof,
  type UnlockStatement,
  verifyDeviceProof,
} from './device-proof.ts';
import { flip, hex, sequence, toHex } from './test-support.ts';

const statement: UnlockStatement = {
  purpose: 'unlock',
  account: 'account-1',
  device: 'device-1',
  session: 'session-1',
  challenge: sequence(32),
};
const statusStatement: DeviceStatusStatement = {
  purpose: 'device-status',
  account: 'account-1',
  device: 'device-1',
  challenge: sequence(32),
};

describe('既知の値', () => {
  it('署名の対象の形が変わらない', () => {
    expect(toHex(encodeStatement(statement))).toBe(
      '00000016746f726973657473752f6465766963652d70726f6f66000000040000000100000006756e6c6f636b' +
        '000000096163636f756e742d31000000086465766963652d310000000973657373696f6e2d31' +
        '00000020000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
    );
  });

  it('端末の状態を聞く署名の対象には、セッションの項目がない', () => {
    expect(toHex(encodeStatement(statusStatement))).toBe(
      '00000016746f726973657473752f6465766963652d70726f6f6600000004000000010000000d6465766963652d737461747573' +
        '000000096163636f756e742d31000000086465766963652d31' +
        '00000020000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
    );
  });

  it('別の実装 (Node.js の OpenSSL) で作った署名を確かめられる', async () => {
    const publicKey = hex(
      '04e92a0d8f0a7228904aa80800df5300cad37cc4517ae472a07e1fdf10501f873726e843ef3e3a90f0c824dd9405bcb130dfdf8906a2deec0950f875de1944eb20',
    );
    const signature = hex(
      '6d3c4cdc3fcd361175ca52472028a5cc8a7e1d042f69733e51b68f7ba9aa07d81efd011329093bc46bfde67f898f3fc08713376e5d8d2b500a89c4f7289c4fe5',
    );
    expect(await verifyDeviceProof(publicKey, statement, signature)).toBe(true);
  });
});

describe('端末の署名鍵', () => {
  it('秘密鍵は取り出せず、署名だけに使える', async () => {
    const { privateKey, publicKey } = await generateDeviceKeyPair();
    expect(privateKey.extractable).toBe(false);
    expect(privateKey.usages).toEqual(['sign']);
    for (const format of ['jwk', 'pkcs8'] as const) {
      await expect(crypto.subtle.exportKey(format, privateKey)).rejects.toThrow();
    }
    expect(publicKey).toHaveLength(65);
    expect(publicKey[0]).toBe(4);
  });

  it('署名した内容だけが通る', async () => {
    const { privateKey, publicKey } = await generateDeviceKeyPair();
    const signature = await signDeviceProof(privateKey, statement);
    expect(signature).toHaveLength(64);
    expect(await verifyDeviceProof(publicKey, statement, signature)).toBe(true);

    const others: DeviceProofStatement[] = [
      statusStatement,
      { ...statement, account: 'account-2' },
      { ...statement, device: 'device-2' },
      { ...statement, session: 'session-2' },
      { ...statement, challenge: flip(statement.challenge, 31) },
      { ...statement, challenge: sequence(31) },
      { ...statement, account: 'account-', device: '1device-1' },
    ];
    for (const other of others) {
      expect(await verifyDeviceProof(publicKey, other, signature)).toBe(false);
    }
  });

  it('端末の状態を聞く署名では、開けない', async () => {
    const { privateKey, publicKey } = await generateDeviceKeyPair();
    const signature = await signDeviceProof(privateKey, statusStatement);
    expect(await verifyDeviceProof(publicKey, statusStatement, signature)).toBe(true);
    expect(await verifyDeviceProof(publicKey, statement, signature)).toBe(false);
  });

  it('セッションの有無の取り違えは、型で断る', () => {
    const { account, device, challenge } = statusStatement;
    const misuse: DeviceProofStatement[] = [
      // @ts-expect-error 開くときは、セッションが要る
      { purpose: 'unlock', account, device, challenge },
      // @ts-expect-error 状態を聞くときは、セッションを持てない
      { purpose: 'device-status', account, device, challenge, session: 'session-1' },
    ];
    expect(misuse).toHaveLength(2);
  });

  it('別の端末の鍵と、改ざんした署名を断る', async () => {
    const { privateKey, publicKey } = await generateDeviceKeyPair();
    const signature = await signDeviceProof(privateKey, statement);
    const other = await generateDeviceKeyPair();
    expect(await verifyDeviceProof(other.publicKey, statement, signature)).toBe(false);
    for (let index = 0; index < signature.length; index++) {
      expect(await verifyDeviceProof(publicKey, statement, flip(signature, index))).toBe(false);
    }
  });

  it('形のおかしい公開鍵と署名は、例外にせず false にする', async () => {
    const { privateKey, publicKey } = await generateDeviceKeyPair();
    const signature = await signDeviceProof(privateKey, statement);
    const zeroPoint = new Uint8Array(65);
    zeroPoint[0] = 4;
    for (const bad of [new Uint8Array(0), publicKey.slice(0, 64), zeroPoint, flip(publicKey, 64)]) {
      expect(await verifyDeviceProof(bad, statement, signature)).toBe(false);
    }
    // 同じ鍵でも、圧縮した点 (33 バイト) は受け付けない。WebCrypto は読めてしまう
    const compressed = publicKey.slice(0, 33);
    compressed[0] = 2 + (Number(publicKey.at(64)) % 2);
    expect(await verifyDeviceProof(compressed, statement, signature)).toBe(false);
    for (const bad of [new Uint8Array(0), signature.slice(0, 63), new Uint8Array(64)]) {
      expect(await verifyDeviceProof(publicKey, statement, bad)).toBe(false);
    }
  });

  it.each([
    { ...statement, account: '' },
    { ...statement, device: '' },
    { ...statement, session: '' },
    { ...statement, challenge: sequence(15) },
  ])('欠けた対象には署名しない', async (invalid) => {
    const { privateKey } = await generateDeviceKeyPair();
    await expect(signDeviceProof(privateKey, invalid)).rejects.toThrow('invalid-input');
  });
});
