import { eq, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { KeyPair, KeyPairStore } from '../application/ports.ts';
import { accountKeyPairs } from './schema.ts';

export function keyPairStore(d1: D1Database): KeyPairStore {
  return {
    async find(accountId) {
      const [keyPair] = await drizzle(d1)
        .select({ publicKey: accountKeyPairs.publicKey, wrap: accountKeyPairs.wrap })
        .from(accountKeyPairs)
        .where(eq(accountKeyPairs.accountId, accountId));
      return keyPair;
    },
  };
}

/** ほかのコンテキストの文に入れる、鍵の組がまだないか、同じ公開鍵かの条件。app/ が渡す */
export function keyPairUsable(accountId: string, publicKey: string): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM account_key_pairs AS made WHERE made.account_id = ${accountId} AND made.public_key <> ${publicKey})`;
}

/** 鍵の組を置く文。household の文と 1 つの batch で流す。もうあれば、替えない */
export function addKeyPair(
  d1: D1Database,
  {
    accountId,
    publicKey,
    wrap,
    createdAt,
  }: KeyPair & { readonly accountId: string; readonly createdAt: number },
  when: SQL,
): BatchItem<'sqlite'> {
  return drizzle(d1)
    .insert(accountKeyPairs)
    .select(sql`SELECT ${accountId}, ${publicKey}, ${wrap}, ${createdAt} WHERE ${when}`)
    .onConflictDoNothing();
}
