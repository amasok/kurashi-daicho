import { describe, expect, it } from 'vitest';
import {
  deriveAuthKey,
  hkdfSha256,
  passkeyPrfInput,
  wrappingKeyFromAccountKey,
  wrappingKeyFromAgentToken,
  wrappingKeyFromPrf,
  wrappingKeyFromRecoveryKey,
} from './derive.ts';
import {
  type AccountKey,
  type AgentToken,
  generateAccountKey,
  generateVaultKey,
  importVaultKey,
  type RecoveryKey,
  toAuthKey,
  toPrfOutput,
  type VaultKey,
} from './secrets.ts';
import { hex, sequence, toHex } from './test-support.ts';

const accountKey = sequence(32) as AccountKey;

// RFC 5869 の付録 A.1〜A.3 (SHA-256)
describe('hkdfSha256', () => {
  it.each([
    {
      secret: '0b'.repeat(22),
      salt: '000102030405060708090a0b0c',
      info: 'f0f1f2f3f4f5f6f7f8f9',
      output:
        '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
    },
    {
      secret: toHex(sequence(80)),
      salt: toHex(sequence(80, 0x60)),
      info: toHex(sequence(80, 0xb0)),
      output:
        'b11e398dc80327a1c8e7f78c596a49344f012eda2d4efad8a050cc4c19afa97c59045a99cac7827271cb41c65e590e09da3275600c2f09b8367793a9aca3db71cc30c58179ec3e87c14c01d5c1f3434f1d87',
    },
    {
      secret: '0b'.repeat(22),
      salt: '',
      info: '',
      output:
        '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8',
    },
  ])('公開されているテストベクタと一致する', async ({ secret, salt, info, output }) => {
    const derived = await hkdfSha256(hex(secret), hex(salt), hex(info), output.length / 2);
    expect(toHex(derived)).toBe(output);
  });
});

// 期待する値は、別の実装 (Python の hmac と Node.js の OpenSSL) で計算した。
// 変わったら、いまある包みと authKey が使えなくなる。
describe('用途ごとの導出', () => {
  it('PRF の入力が既知の値になる', () => {
    expect(toHex(passkeyPrfInput())).toBe('746f726973657473752f76312f706173736b65792d707266');
  });

  it('authKey が既知の値になる', async () => {
    expect(toHex(await deriveAuthKey(accountKey))).toBe(
      '91b39c5e17e30a40e662edf392612520f665c8661df2d537f462460964ace2a5',
    );
  });

  it.each([
    {
      derive: () => wrappingKeyFromPrf(toPrfOutput(sequence(32))),
      kind: 'passkey',
      expected: '5cbe64ea1b5221d857a9c94a0562fa89afb0fb69c7e9721dee6b7cf24f4a7459',
    },
    {
      derive: () => wrappingKeyFromRecoveryKey(sequence(16) as RecoveryKey),
      kind: 'recovery',
      expected: '5ca9fac97036094a0da5850664191f250fca83c73bc4dc8c0653ad49e35a720c',
    },
    {
      derive: () => wrappingKeyFromAccountKey(accountKey),
      kind: 'vault',
      expected: '4d3cdbe56a2e8a7e39fc652bcfe7f6511734e35dba08477b1bbc228339a59b06',
    },
    {
      derive: () => wrappingKeyFromAgentToken(sequence(32) as AgentToken),
      kind: 'agent',
      expected: '327340bbf1a1a8e79d6bba0afd24ff7af4c10714e519f6a39a379e7e59c862c7',
    },
  ])('$kind の包む鍵が既知の値で、取り出せない', async ({ derive, kind, expected }) => {
    const wrappingKey = await derive();
    expect(wrappingKey.kind).toBe(kind);
    await expectSameAesKey(wrappingKey.key, expected);
    await expect(crypto.subtle.exportKey('raw', wrappingKey.key)).rejects.toThrow();
  });
});

describe('鍵の種類', () => {
  it('AK と VK は、毎回違う 32 バイト', () => {
    const keys = [
      generateAccountKey(),
      generateAccountKey(),
      generateVaultKey(),
      generateVaultKey(),
    ];
    expect(keys.map((key) => key.length)).toEqual([32, 32, 32, 32]);
    expect(new Set(keys.map(toHex)).size).toBe(4);
  });

  it.each([0, 16, 31, 33])('%i バイトの PRF の出力と authKey を断る', (length) => {
    expect(() => toPrfOutput(sequence(length))).toThrow('invalid-input');
    expect(() => toAuthKey(sequence(length))).toThrow('invalid-input');
  });

  it('PRF の出力と authKey は、大きいバッファの一部からその範囲だけを写し取る', () => {
    for (const convert of [toPrfOutput, toAuthKey]) {
      const buffer = sequence(48);
      const converted = convert(buffer.subarray(8, 40));
      buffer.fill(0);
      expect(toHex(converted)).toBe(toHex(sequence(32, 8)));
    }
  });

  it('VK は、取り出せず、鍵の導出だけに使える鍵になる', async () => {
    const key = await importVaultKey(sequence(32) as VaultKey);
    expect(key.extractable).toBe(false);
    expect([...key.usages]).toEqual(['deriveKey']);
    expect(key.algorithm.name).toBe('HKDF');
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
    await expect(
      crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, key, new Uint8Array(1)),
    ).rejects.toThrow();

    // 導いた鍵は、VK そのものから導いたものと同じになる
    const info = new TextEncoder().encode('test');
    const derived = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info },
      key,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    );
    await expectSameAesKey(
      derived,
      toHex(await hkdfSha256(sequence(32), new Uint8Array(0), info, 32)),
    );
    await expect(importVaultKey(sequence(16) as VaultKey)).rejects.toThrow('invalid-input');
  });

  it('種類の違う鍵は、型で断る', () => {
    const misuse = (vaultKey: VaultKey, recoveryKey: RecoveryKey) => [
      // @ts-expect-error VK から authKey は導けない
      deriveAuthKey(vaultKey),
      // @ts-expect-error 復旧キーから VK を包む鍵は導けない
      wrappingKeyFromAccountKey(recoveryKey),
      // @ts-expect-error AK は PRF の出力ではない
      wrappingKeyFromPrf(accountKey),
      // @ts-expect-error 種類を確かめていないバイト列は使えない
      wrappingKeyFromPrf(sequence(32)),
      // @ts-expect-error AK を authKey として扱えない
      toAuthKey(accountKey),
      // @ts-expect-error AK を端末に置く鍵にはできない
      importVaultKey(accountKey),
    ];
    expect(misuse).toBeTypeOf('function');
  });
});

/** 取り出せない鍵の中身を、同じ入力の暗号文を比べて確かめる */
async function expectSameAesKey(actual: CryptoKey, expected: string) {
  const algorithm = { name: 'AES-GCM', iv: new Uint8Array(12) };
  const expectedKey = await crypto.subtle.importKey('raw', hex(expected), 'AES-GCM', false, [
    'encrypt',
  ]);
  const [a, b] = await Promise.all(
    [actual, expectedKey].map((key) => crypto.subtle.encrypt(algorithm, key, new Uint8Array(16))),
  );
  expect(toHex(new Uint8Array(a ?? []))).toBe(toHex(new Uint8Array(b ?? [])));
}
