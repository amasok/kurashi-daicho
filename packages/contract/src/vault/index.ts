import * as z from 'zod';
import { idSchema, wrappedKeySchema } from '../encoding/index.ts';

/** 自分が開ける保管庫と、その鍵 (VK) の包み */
export const vaultKeyWrapsResponseSchema = z.strictObject({
  vaults: z.array(
    z.strictObject({
      id: idSchema,
      kind: z.enum(['personal']),
      keyVersion: z.int().positive(),
      keyWrap: wrappedKeySchema,
    }),
  ),
});
export type VaultKeyWrapsResponse = z.infer<typeof vaultKeyWrapsResponseSchema>;
