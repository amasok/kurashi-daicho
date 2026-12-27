import { DELETED_LIFETIME } from '@torisetsu/domain/library';
import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import { ALL, byteLength, dayOf } from './conditions.ts';
import {
  files,
  manualFetches,
  productCounts,
  products,
  productWriteCounts,
  productWrites,
  r2Operations,
  storageUsage,
} from './schema.ts';

// 1 回で書く数。片付けだけで D1 の無料の枠 (1 日 10 万行の書き込み) を使い切らない。
// 残りは次の日に続ける
const MAX_WRITES = 10_000;
const MAX_PURGES = 1_000;
const MAX_PURGED_FILES = 3_000;

/** R2 を呼んだ回数を残す長さ。請求の月と見比べられるように、2 か月分 */
const OPERATIONS_LIFETIME = 62 * 24 * 60 * 60_000;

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
    db.delete(manualFetches).where(sql`day < ${dayOf(now)}`),
    db.delete(r2Operations).where(sql`day < ${dayOf(now - OPERATIONS_LIFETIME)}`),
  ]);
}

/** まとめて消せないときに、分けて試す組の数 */
const MAX_GROUPS = 10;

/** 使用量と製品の数を数える単位 */
interface Group {
  readonly vaultId: string;
  readonly createdBy: string;
}

/**
 * 消してから 30 日たった製品を、完全に消す。
 *
 * まとめて消せなければ、保管庫と入れた人の組に分けて消す。使用量がずれているなどで消せない組があっても、
 * ほかの組は進める。
 * @param reportFailure 1 組ずつの失敗
 */
export async function purgeDeletedProducts(
  d1: D1Database,
  now: number,
  reportFailure: () => void,
): Promise<void> {
  try {
    await purge(d1, now, { products: MAX_PURGES, files: MAX_PURGED_FILES });
    return;
  } catch {
    // どの組が消せないのかは、1 つずつ試さないと分からない
  }
  const groups = await drizzle(d1)
    .selectDistinct({ vaultId: products.vaultId, createdBy: products.createdBy })
    .from(products)
    .where(due(now))
    // 消せない組が多くても、毎日同じものだけを試さない
    .orderBy(sql`random()`)
    .limit(MAX_GROUPS);
  const share = (most: number) => Math.floor(most / groups.length);
  for (const group of groups) {
    try {
      await purge(d1, now, { products: share(MAX_PURGES), files: share(MAX_PURGED_FILES) }, group);
    } catch {
      reportFailure();
    }
  }
}

const due = (now: number) => sql`deleted_at <= ${now - DELETED_LIFETIME} AND record IS NOT NULL`;

async function purge(
  d1: D1Database,
  now: number,
  most: { readonly products: number; readonly files: number },
  only?: Group,
): Promise<void> {
  const db = drizzle(d1);
  const chosen = only
    ? sql`AND vault_id = ${only.vaultId} AND created_by = ${only.createdBy}`
    : sql``;
  const oldest = sql`SELECT * FROM products WHERE ${due(now)} ${chosen} ORDER BY deleted_at, vault_id, id LIMIT ${most.products}`;
  // ファイルも 1 つにつき 1 行書くので、合わせて most.files まで。1 つ目は、数によらず消す
  const counted = sql`SELECT oldest.*, row_number() OVER by_age AS place, sum((SELECT count(*) FROM files WHERE vault_id = oldest.vault_id AND product_id = oldest.id)) OVER by_age AS files FROM (${oldest}) AS oldest WINDOW by_age AS (ORDER BY deleted_at, vault_id, id)`;
  const purged = sql`SELECT vault_id, id, created_by, ${byteLength(sql`record`)} AS bytes, row_number() OVER (PARTITION BY vault_id ORDER BY change) AS position FROM (${counted}) WHERE place = 1 OR files <= ${most.files}`;
  await db.batch([
    db
      .update(storageUsage)
      .set({ recordBytes: sql`${storageUsage.recordBytes} - gone.bytes` })
      .from(
        sql`(WITH due AS MATERIALIZED (${purged}) SELECT scope, sum(bytes) AS bytes FROM (SELECT created_by AS scope, bytes FROM due UNION ALL SELECT ${ALL}, bytes FROM due) GROUP BY scope) AS gone`,
      )
      .where(sql`${storageUsage.scope} = gone.scope`),
    db
      .update(productCounts)
      .set({ products: sql`${productCounts.products} - gone.products` })
      .from(sql`(SELECT vault_id, count(*) AS products FROM (${purged}) GROUP BY vault_id) AS gone`)
      .where(sql`${productCounts.vaultId} = gone.vault_id`),
    db
      .update(files)
      .set({ state: 'deleting', deleteAt: null })
      .where(
        sql`(${files.vaultId}, ${files.productId}) IN (SELECT vault_id, id FROM (${purged})) AND ${files.state} <> 'deleting'`,
      ),
    db
      .update(products)
      .set({
        record: null,
        version: sql`${products.version} + 1`,
        changedAt: now,
        change: sql`due.latest + due.position`,
      })
      .from(
        sql`(SELECT found.*, (SELECT max(change) FROM products WHERE vault_id = found.vault_id) AS latest FROM (${purged}) AS found) AS due`,
      )
      .where(sql`${products.vaultId} = due.vault_id AND ${products.id} = due.id`),
  ]);
}

/**
 * 消えるアカウントの使用量を消し、記録の分を全体からも引く文。記録は保管庫と一緒に消える。
 * ファイルの分は、R2 から消すまで全体に数えておく (file-cleanup.ts)。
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
