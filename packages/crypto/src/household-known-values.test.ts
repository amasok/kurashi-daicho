import { expect, it } from 'vitest';
import { EXPECTED, openKnownValues } from './household-known-values.ts';

it('共有の保管庫の鍵の、既知の値をすべて開ける', async () => {
  expect(await openKnownValues()).toEqual(EXPECTED);
});
