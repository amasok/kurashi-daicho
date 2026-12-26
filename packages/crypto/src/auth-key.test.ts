import { describe, expect, it } from 'vitest';
import { hashAuthKey, verifyAuthKey } from './auth-key.ts';
import { type AccountKey, toAuthKey } from './secrets.ts';
import { flip, hex, sequence, toHex } from './test-support.ts';

const authKey = toAuthKey(hex('91b39c5e17e30a40e662edf392612520f665c8661df2d537f462460964ace2a5'));

describe('authKey', () => {
  it('置く値が既知の値になる', async () => {
    expect(toHex(await hashAuthKey(authKey))).toBe(
      'ee3d279b7c70e900f5c1647c54e0fdcca62a26c9d1a9f1dd4f5cfc7d0c7fb218',
    );
  });

  it('同じ authKey だけが通る', async () => {
    const hash = await hashAuthKey(authKey);
    expect(await verifyAuthKey(authKey, hash)).toBe(true);
    for (const index of [0, 15, 31]) {
      expect(await verifyAuthKey(toAuthKey(flip(authKey, index)), hash)).toBe(false);
      expect(await verifyAuthKey(authKey, flip(hash, index))).toBe(false);
    }
  });

  it('置いた値が空や途中までのときは通さない', async () => {
    const hash = await hashAuthKey(authKey);
    expect(await verifyAuthKey(authKey, new Uint8Array(0))).toBe(false);
    expect(await verifyAuthKey(authKey, hash.slice(0, 31))).toBe(false);
  });

  it('AK をそのまま渡すと、型で断る', () => {
    // @ts-expect-error AK は authKey ではない
    const misuse = () => hashAuthKey(sequence(32) as AccountKey);
    expect(misuse).toBeTypeOf('function');
  });
});
