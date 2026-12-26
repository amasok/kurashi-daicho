import { DELETED_LIFETIME } from '@torisetsu/domain/library';
import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import { ALL, byteLength, dayOf } from './product-store.ts';
import {
  productCounts,
  products,
  productWriteCounts,
  productWrites,
  storageUsage,
} from './schema.ts';

// 1 回で書く数。片付けだけで D1 の無料の枠 (1 日 10 万行の書き込み) を使い切らない。
// 残りは次の日に続ける
const MAX_WRITES = 10_000;
const MAX_PURGES = 1_000;

/** 期限の切れた、送信の ID と、前の日の回数を消す */
export async function deleteExpiredWrites(d1: D1Database, now: number): Promise<void> {
  const db = drizzle(d1);
  await db.batch([
    db
      .delete(productWrites)
      .where(
        sql`(vault_id, product_id, id) IN (SELECT vault_id, product_id, id FROM product_writes WHERE expires_at <= ${now} LIMIT ${MAX_WRITES})`,
      ),
    db.delete(productWriteCounts).where(sql`day < ${dayOf(now)}`),
  ]);
}

/** 消してから 30 日たった製品を、完全に消す */
export async function purgeDeletedProducts(d1: D1Database, now: number): Promise<void> {
  const db = drizzle(d1);
  const due = sql`SELECT vault_id, id, created_by, ${byteLength(sql`record`)} AS bytes, row_number() OVER (PARTITION BY vault_id ORDER BY change) AS position FROM (SELECT * FROM products WHERE deleted_at <= ${now - DELETED_LIFETIME} AND record IS NOT NULL ORDER BY deleted_at, vault_id, id LIMIT ${MAX_PURGES})`;
  await db.batch([
    db
      .update(storageUsage)
      .set({ recordBytes: sql`${storageUsage.recordBytes} - gone.bytes` })
      .from(
        sql`(WITH due AS MATERIALIZED (${due}) SELECT scope, sum(bytes) AS bytes FROM (SELECT created_by AS scope, bytes FROM due UNION ALL SELECT ${ALL}, bytes FROM due) GROUP BY scope) AS gone`,
      )
      .where(sql`${storageUsage.scope} = gone.scope`),
    db
      .update(productCounts)
      .set({ products: sql`${productCounts.products} - gone.products` })
      .from(sql`(SELECT vault_id, count(*) AS products FROM (${due}) GROUP BY vault_id) AS gone`)
      .where(sql`${productCounts.vaultId} = gone.vault_id`),
    db
      .update(products)
      .set({
        record: null,
        version: sql`${products.version} + 1`,
        changedAt: now,
        change: sql`due.latest + due.position`,
      })
      .from(
        sql`(SELECT found.*, (SELECT max(change) FROM products WHERE vault_id = found.vault_id) AS latest FROM (${due}) AS found) AS due`,
      )
      .where(sql`${products.vaultId} = due.vault_id AND ${products.id} = due.id`),
  ]);
}

/**
 * 消えるアカウントの、記録の使用量を消して、全体からも引く文。記録は保管庫と一緒に消える。
 * @param accountIds アカウントの ID を選ぶ問い合わせ。identity が組み立てる
 */
export function deleteUsage(
  d1: D1Database,
  accountIds: SQL,
): [BatchItem<'sqlite'>, BatchItem<'sqlite'>] {
  const db = drizzle(d1);
  const own = sql`FROM storage_usage AS own WHERE own.scope IN (${accountIds})`;
  return [
    db
      .update(storageUsage)
      .set({
        recordBytes: sql`${storageUsage.recordBytes} - (SELECT sum(own.record_bytes) ${own})`,
      })
      .where(sql`${storageUsage.scope} = ${ALL} AND EXISTS (SELECT 1 ${own})`),
    db.delete(storageUsage).where(sql`${storageUsage.scope} IN (${accountIds})`),
  ];
}
