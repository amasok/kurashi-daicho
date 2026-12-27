import { describe, expect, it } from 'vitest';
import { openPreviousKey, type PreviousKeyContext, sealPreviousKey } from './previous-key.ts';
import { encryptRecord, recordKeyFromVaultKey } from './record.ts';
import { importVaultKey, type VaultKey } from './secrets.ts';
import { flip, sequence } from './test-support.ts';

const context: PreviousKeyContext = { vault: 'vault-1', keyVersion: 4, previousVersion: 3 };
const vaultKey = (from: number) => sequence(32, from) as VaultKey;
const recordKey = async (from: number) =>
  recordKeyFromVaultKey(await importVaultKey(vaultKey(from)));

describe('前の版の鍵', () => {
  it('新しい鍵から、続けて古い鍵へたどれる。版は飛んでもよい', async () => {
    const jump = { vault: 'vault-1', keyVersion: 2000, previousVersion: 4 };
    const newest = await sealPreviousKey(await recordKey(3), jump, vaultKey(2));
    const older = await sealPreviousKey(await recordKey(2), context, vaultKey(1));
    expect(newest).toHaveLength(61);

    const middle = await openPreviousKey(await recordKey(3), jump, newest);
    expect(middle).toEqual(vaultKey(2));
    const middleKey = await recordKeyFromVaultKey(await importVaultKey(middle));
    expect(await openPreviousKey(middleKey, context, older)).toEqual(vaultKey(1));
  });

  it('保管庫・版・鍵・暗号文のどれを替えても断る', async () => {
    const key = await recordKey(2);
    const sealed = await sealPreviousKey(key, context, vaultKey(1));
    for (const attempt of [
      () => openPreviousKey(key, { ...context, vault: 'vault-2' }, sealed),
      () => openPreviousKey(key, { ...context, keyVersion: 5 }, sealed),
      () => openPreviousKey(key, { ...context, previousVersion: 2 }, sealed),
      async () => openPreviousKey(await recordKey(1), context, sealed),
      () => openPreviousKey(key, context, flip(sealed, 30)),
    ]) {
      await expect(attempt()).rejects.toThrow('decryption-failed');
    }
  });

  it('同じ鍵で暗号化した、32 バイトの別の記録を、鍵として開かない', async () => {
    const key = await recordKey(2);
    const record = await encryptRecord(
      key,
      { vault: 'vault-1', keyVersion: 4, type: 'product', id: 'vault-1', version: 3 },
      sequence(32),
    );
    await expect(openPreviousKey(key, context, record)).rejects.toThrow('decryption-failed');
  });

  it('前でない版と、32 バイトでない鍵は置かない', async () => {
    const key = await recordKey(2);
    for (const previousVersion of [0, 4, 5]) {
      await expect(
        sealPreviousKey(key, { ...context, previousVersion }, vaultKey(1)),
      ).rejects.toThrow('invalid-input');
    }
    await expect(sealPreviousKey(key, context, sequence(16) as VaultKey)).rejects.toThrow(
      'invalid-input',
    );
  });
});
