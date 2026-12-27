import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import { ALL, byteLength } from './conditions.ts';
import { files, products, storageUsage } from './schema.ts';

/**
 * 保管庫を出る人が入れたものを、残る人の分に数え直す文。人が出るのと同じ batch で流す。
 * 全体の量は変わらず、変更の番号も進めない。受け取る人の上限は見ない。
 * 「消している」ファイルも替える。消したときに引く相手と、数えてある相手をずらさないため
 * @param moves 列が `vault_id`・`from_id`・`to_id` の問い合わせ。同じ batch の途中で変わらないこと
 */
export function moveOwnership(d1: D1Database, moves: SQL): BatchItem<'sqlite'>[] {
  const db = drizzle(d1);
  // CROSS JOIN は、出る人がいないときに、記録とファイルの表を読ませないため
  const records = sql`SELECT moves.from_id, moves.to_id, ${byteLength(sql`moved.record`)} AS record_bytes, 0 AS file_bytes, 0 AS files FROM (${moves}) AS moves CROSS JOIN products AS moved WHERE moved.vault_id = moves.vault_id AND moved.created_by = moves.from_id AND moved.record IS NOT NULL`;
  const stored = sql`SELECT moves.from_id, moves.to_id, 0, moved.bytes, 1 FROM (${moves}) AS moves CROSS JOIN files AS moved WHERE moved.vault_id = moves.vault_id AND moved.created_by = moves.from_id`;
  const recipient = (table: 'products' | 'files') =>
    sql`(SELECT moves.to_id FROM (${moves}) AS moves WHERE moves.vault_id = ${sql.raw(table)}.vault_id AND moves.from_id = ${sql.raw(table)}.created_by)`;
  return [
    db
      .insert(storageUsage)
      .select(sql`SELECT DISTINCT moves.to_id, 0, 0, 0 FROM (${moves}) AS moves WHERE 1`)
      .onConflictDoNothing(),
    db
      .update(storageUsage)
      .set({
        recordBytes: sql`${storageUsage.recordBytes} + shifted.record_bytes`,
        fileBytes: sql`${storageUsage.fileBytes} + shifted.file_bytes`,
        files: sql`${storageUsage.files} + shifted.files`,
      })
      .from(
        sql`(WITH moved AS MATERIALIZED (${records} UNION ALL ${stored}) SELECT scope, sum(record_bytes) AS record_bytes, sum(file_bytes) AS file_bytes, sum(files) AS files FROM (SELECT from_id AS scope, -record_bytes AS record_bytes, -file_bytes AS file_bytes, -files AS files FROM moved UNION ALL SELECT to_id, record_bytes, file_bytes, files FROM moved) GROUP BY scope) AS shifted`,
      )
      .where(sql`${storageUsage.scope} = shifted.scope`),
    db
      .update(products)
      .set({ createdBy: recipient('products') })
      .where(
        sql`(${products.vaultId}, ${products.id}) IN (SELECT moved.vault_id, moved.id FROM (${moves}) AS moves CROSS JOIN products AS moved WHERE moved.vault_id = moves.vault_id AND moved.created_by = moves.from_id AND moved.record IS NOT NULL)`,
      ),
    db
      .update(files)
      .set({ createdBy: recipient('files') })
      .where(
        sql`${files.id} IN (SELECT moved.id FROM (${moves}) AS moves CROSS JOIN files AS moved WHERE moved.vault_id = moves.vault_id AND moved.created_by = moves.from_id)`,
      ),
  ];
}

/**
 * なくなる保管庫の記録の使用量を、入れた人と全体から引く文。保管庫を消す文より前に置く。
 * ファイルの分は、R2 から消すまで数えておく (file-cleanup.ts)
 * @param vaultIds 保管庫の ID を選ぶ問い合わせ
 */
export function releaseRecords(d1: D1Database, vaultIds: SQL): BatchItem<'sqlite'> {
  return drizzle(d1)
    .update(storageUsage)
    .set({ recordBytes: sql`${storageUsage.recordBytes} - gone.bytes` })
    .from(
      sql`(WITH gone AS MATERIALIZED (SELECT stored.created_by, ${byteLength(sql`stored.record`)} AS bytes FROM products AS stored WHERE stored.vault_id IN (${vaultIds}) AND stored.record IS NOT NULL) SELECT scope, sum(bytes) AS bytes FROM (SELECT created_by AS scope, bytes FROM gone UNION ALL SELECT ${ALL}, bytes FROM gone) GROUP BY scope) AS gone`,
    )
    .where(sql`${storageUsage.scope} = gone.scope`);
}

/** ほかのコンテキストの文に入れる、「消したもの」のほかに記録が残っているかの条件 */
export const hasLiveProducts = (vaultId: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM products AS live WHERE live.vault_id = ${vaultId} AND live.record IS NOT NULL AND live.deleted_at IS NULL)`;
