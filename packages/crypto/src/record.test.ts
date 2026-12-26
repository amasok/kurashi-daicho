import { describe, expect, it } from 'vitest';
import {
  decryptRecord,
  encryptRecord,
  recordAdditionalData,
  type RecordContext,
  recordKeyFromVaultKey,
} from './record.ts';
import { importVaultKey, type VaultKey } from './secrets.ts';
import { flip, hex, sequence, toHex } from './test-support.ts';

const context: RecordContext = {
  vault: 'vault-1',
  keyVersion: 2,
  type: 'product',
  id: 'product-1',
  version: 3,
};
const plaintext = new TextEncoder().encode('{"format":1}');
const keyFrom = async (first = 0) =>
  recordKeyFromVaultKey(await importVaultKey(sequence(32, first) as VaultKey));

// 期待する値は、別の実装 (Python の hmac と Node.js の OpenSSL) で計算した。IV は a5 を 12 個。
// 変わったら、いまある記録が開けなくなる。
describe('既知の値', () => {
  it('前に作った記録を開ける', async () => {
    const encrypted = hex(
      '01a5a5a5a5a5a5a5a5a5a5a5a5f45a4480c056b48294d25dcf1a78ef97c00f577ef7a57cc1ae9993b8',
    );
    expect(toHex(await decryptRecord(await keyFrom(), context, encrypted))).toBe(toHex(plaintext));
  });

  it('追加の認証データの形が変わらない', () => {
    expect(toHex(recordAdditionalData(context))).toBe(
      '00000010746f726973657473752f7265636f7264' +
        '0000000400000001' +
        '000000077661756c742d31' +
        '0000000400000002' +
        '0000000770726f64756374' +
        '0000000970726f647563742d31' +
        '0000000400000003',
    );
  });
});

describe('暗号化する', () => {
  it('開くと元に戻り、長さは 29 バイト増える', async () => {
    const key = await keyFrom();
    const encrypted = await encryptRecord(key, context, plaintext);
    expect(encrypted).toHaveLength(plaintext.length + 29);
    expect(toHex(await decryptRecord(key, context, encrypted))).toBe(toHex(plaintext));
  });

  it('同じものを暗号化しても、IV は毎回違う', async () => {
    const key = await keyFrom();
    const ivs = await Promise.all(
      Array.from({ length: 50 }, async () =>
        toHex((await encryptRecord(key, context, plaintext)).slice(1, 13)),
      ),
    );
    expect(new Set(ivs).size).toBe(50);
  });

  it('記録の鍵は取り出せない', async () => {
    const { key } = await keyFrom();
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
  });

  it('空の記録と、あいまいな対象を断る', async () => {
    const key = await keyFrom();
    await expect(encryptRecord(key, context, new Uint8Array(0))).rejects.toThrow('invalid-input');
    for (const invalid of [
      { ...context, vault: '' },
      { ...context, type: '' },
      { ...context, id: '' },
      { ...context, keyVersion: 0 },
      { ...context, version: 0 },
      { ...context, version: 1.5 },
      { ...context, version: 2 ** 32 },
    ]) {
      await expect(encryptRecord(key, invalid, plaintext)).rejects.toThrow('invalid-input');
    }
  });
});

describe('開く', () => {
  it.each([
    ['別の保管庫のもの', { ...context, vault: 'vault-2' }],
    ['別の製品のもの', { ...context, id: 'product-2' }],
    ['別の種類のもの', { ...context, type: 'other' }],
    ['保管庫の鍵の版が違うもの', { ...context, keyVersion: 1 }],
    ['古い版を新しい版と偽ったもの', { ...context, version: 4 }],
    ['2 つの版を入れ替えたもの', { ...context, keyVersion: 3, version: 2 }],
    ['項目の切れ目を動かしたもの', { ...context, type: 'productp', id: 'roduct-1' }],
  ])('%s を断る', async (_, other) => {
    const key = await keyFrom();
    const encrypted = await encryptRecord(key, context, plaintext);
    await expect(decryptRecord(key, other, encrypted)).rejects.toThrow('decryption-failed');
  });

  it('別の保管庫の鍵では開けない', async () => {
    const encrypted = await encryptRecord(await keyFrom(), context, plaintext);
    await expect(decryptRecord(await keyFrom(1), context, encrypted)).rejects.toThrow(
      'decryption-failed',
    );
  });

  it('どの 1 バイトを変えても、どこで切り詰めても断る', async () => {
    const key = await keyFrom();
    const encrypted = await encryptRecord(key, context, plaintext);
    for (let index = 0; index < encrypted.length; index++) {
      await expect(decryptRecord(key, context, flip(encrypted, index))).rejects.toThrow(
        index === 0 ? 'unsupported-format' : 'decryption-failed',
      );
      // 平文が 1 バイトも残らない長さは、開く前に断る
      await expect(decryptRecord(key, context, encrypted.slice(0, index))).rejects.toThrow(
        index < 30 ? 'invalid-input' : 'decryption-failed',
      );
    }
  });
});
