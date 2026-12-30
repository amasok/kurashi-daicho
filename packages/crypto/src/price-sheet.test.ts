import { describe, expect, it } from 'vitest';
import { priceSheetIds } from './price-sheet.ts';
import { generateVaultKey, importVaultKey, type VaultKey } from './secrets.ts';
import { sequence } from './test-support.ts';

const PLACES = [2026, 2027].flatMap((year) => [0, 1].map((part) => ({ year, part })));

/** HKDF と HMAC を、別の実装 (Python の標準のもの) で計算したもの */
const KNOWN = [
  '7ec37226-2e57-4eb6-bd17-45f57beb61c8',
  '6603f145-c2c9-417f-9d61-e3e4a0d49e54',
  'c5a7ca28-d86a-47b0-afc7-7c1ce4c413a3',
  'f7c7a06d-2674-4e14-89b7-e1dfbccbcfc7',
];

describe('priceSheetIds', () => {
  it('同じ鍵なら、いつも同じ ID になる。変えると、前に作った記録を見つけられなくなる', async () => {
    const key = await importVaultKey(sequence(32) as VaultKey);
    expect(await priceSheetIds(key, PLACES)).toEqual(KNOWN);
  });

  it('場所か鍵が違えば、違う ID になり、どれも乱数の ID と同じ形', async () => {
    const ids = (
      await Promise.all(
        [generateVaultKey(), generateVaultKey()].map(async (key) =>
          priceSheetIds(await importVaultKey(key), PLACES),
        ),
      )
    ).flat();
    expect(new Set(ids).size).toBe(8);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });
});
