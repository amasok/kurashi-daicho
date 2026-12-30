import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import {
  MAX_FILES_PER_ACCOUNT,
  MAX_PRODUCTS,
  MAX_RECORD_BYTES_TOTAL,
} from '../application/limits.ts';
import type { MoveRefusal, ProductMove, ProductMover, Refusal } from '../application/ports.ts';
import {
  type AccessConditions,
  ALL,
  byteLength,
  dayOf,
  firstUnmet,
  nextChange,
  ONE_ROW,
  productsIn,
} from './conditions.ts';
import { countWrite, currentProduct, type RecordSignals, writtenToday } from './product-store.ts';
import { files, productCounts, productMoves, products, storageUsage } from './schema.ts';

export interface MoveAccess extends AccessConditions {
  /** 元の保管庫の人への知らせを足す文。household が組み立てる */
  readonly addMovedOutEvent: (
    d1: D1Database,
    event: NonNullable<ProductMove['event']> & {
      readonly vaultId: string;
      readonly accountId: string;
      readonly createdAt: number;
    },
    when: SQL,
  ) => BatchItem<'sqlite'>;
}

/** @param writesPerDay アプリ全体で、1 日に製品を書ける回数。移すのも、ここに数える (docs/cost.md) */
export function productMover(
  d1: D1Database,
  access: MoveAccess,
  writesPerDay: number,
  signals: Pick<RecordSignals, 'remove'>,
): ProductMover {
  const db = drizzle(d1);
  return {
    async move(session, { from, version, to, event }, now) {
      const { accountId } = session;
      const current = currentProduct(from);
      const moved = sql`FROM product_moves AS moved WHERE moved.vault_id = ${from.vaultId} AND moved.product_id = ${from.productId} AND moved.to_vault_id = ${to.vaultId} AND moved.to_product_id = ${to.productId}`;
      // 「消している」ものは元に残し、置いた人の分に数えたまま、R2 から消えるのを待つ
      const attached = sql`FROM files AS own WHERE own.vault_id = ${from.vaultId} AND own.product_id = ${from.productId} AND own.state <> 'deleting'`;
      const others = sql`${attached} AND own.created_by IS NOT ${accountId}`;
      const bytes = Math.floor((to.record.length * 3) / 4);
      const old = byteLength(sql`record`);
      const used = (column: 'record_bytes' | 'file_bytes' | 'files', scope: string) =>
        sql`coalesce((SELECT ${sql.raw(column)} FROM storage_usage WHERE scope = ${scope}), 0)`;
      const recordFits = (scope: string, growth: SQL, limit: number) =>
        sql`(${growth} <= 0 OR ${used('record_bytes', scope)} + ${growth} <= ${limit})`;
      // 8 行までを 1 回と数える (docs/cost.md)
      const writes = sql`(2 + ((SELECT count(*) ${attached}) + 1) / 2)`;

      const outcome = firstUnmet<'already-moved' | Refusal | MoveRefusal>([
        ['unauthenticated', access.sessionOpen(session, now)],
        ['read-only', access.sessionWritable(session, now)],
        ['not-found', access.vaultOpenable(accountId, from.vaultId)],
        ['not-found', sql`EXISTS (${current(sql`1`)})`],
        // 送り直しは、権限を下げられた後でも、移せていたと伝える
        ['already-moved', sql`NOT EXISTS (SELECT 1 ${moved})`],
        ['view-only', access.vaultWritable(accountId, from.vaultId)],
        [
          'not-creator',
          access.vaultMovable(accountId, from.vaultId, current(sql`created_by = ${accountId}`)),
        ],
        // 外してから 30 日たっていない書類も、入れた人が戻せるので数える
        [
          'others-files',
          access.vaultMovable(accountId, from.vaultId, sql`NOT EXISTS (SELECT 1 ${others})`),
        ],
        [
          'version-conflict',
          current(sql`version = ${version} AND deleted_at IS NULL AND record IS NOT NULL`),
        ],
        ['invalid-move', from.vaultId === to.vaultId ? sql`0` : sql`1`],
        [
          'invalid-move',
          sql`${access.vaultShared(from.vaultId)} = ${event === null ? sql`0` : sql`1`}`,
        ],
        ['destination-unavailable', access.vaultWritable(accountId, to.vaultId)],
        [
          'invalid-move',
          sql`NOT EXISTS (SELECT 1 FROM products AS taken WHERE taken.vault_id = ${to.vaultId} AND taken.id = ${to.productId})`,
        ],
        ['vault-key-changed', access.vaultOpenable(accountId, to.vaultId, to.keyVersion)],
        ...(event
          ? ([
              [
                'vault-key-changed',
                access.vaultOpenable(accountId, from.vaultId, event.keyVersion),
              ],
            ] as const)
          : []),
        ['too-many-products', sql`${productsIn(to.vaultId)} < ${MAX_PRODUCTS}`],
        [
          'storage-full',
          sql`${recordFits(
            accountId,
            sql`(${bytes} - (${current(sql`CASE WHEN created_by = ${accountId} THEN ${old} ELSE 0 END`)}))`,
            MAX_RECORD_BYTES_TOTAL.perAccount,
          )} AND ${recordFits(ALL, sql`(${bytes} - (${current(old)}))`, MAX_RECORD_BYTES_TOTAL.all)}`,
        ],
        // もう自分の分に数えてあるファイルは、上限に達していても移せる
        [
          'file-storage-full',
          sql`(SELECT count(*) = 0 OR (${used('file_bytes', accountId)} + sum(own.bytes) <= ${MAX_FILES_PER_ACCOUNT.bytes} AND ${used('files', accountId)} + count(*) <= ${MAX_FILES_PER_ACCOUNT.files}) ${others})`,
        ],
        ['daily-limit', sql`${writtenToday(dayOf(now))} + ${writes} <= ${writesPerDay}`],
      ]);

      // 移した印が書けて、元の記録がまだ残っているときだけ、続きを書く。送り直しでは残っていない。
      // 元の記録を印にするのは最後にする。それまで条件は変わらない
      const recorded = sql`EXISTS (SELECT 1 ${moved}) AND (${current(sql`record IS NOT NULL`)})`;
      const leaving = sql`SELECT created_by AS scope, -${old} AS record_bytes, 0 AS file_bytes, 0 AS files FROM products WHERE vault_id = ${from.vaultId} AND id = ${from.productId} UNION ALL SELECT own.created_by, 0, -own.bytes, -1 ${attached}`;
      const shifted = sql`(WITH leaving AS MATERIALIZED (${leaving}) SELECT scope, sum(record_bytes) AS record_bytes, sum(file_bytes) AS file_bytes, sum(files) AS files FROM (SELECT * FROM leaving UNION ALL SELECT ${accountId}, 0, -file_bytes, -files FROM leaving UNION ALL SELECT ${accountId}, ${bytes}, 0, 0 UNION ALL SELECT ${ALL}, record_bytes, 0, 0 FROM leaving UNION ALL SELECT ${ALL}, ${bytes}, 0, 0) GROUP BY scope) AS shifted`;

      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .insert(productMoves)
          .select(
            sql`SELECT ${from.vaultId}, ${from.productId}, ${to.vaultId}, ${to.productId} WHERE ${outcome} IS NULL`,
          ),
        db
          .insert(storageUsage)
          .select(sql`SELECT ${accountId}, 0, 0, 0 WHERE ${recorded}`)
          .onConflictDoNothing(),
        db
          .update(storageUsage)
          .set({
            recordBytes: sql`${storageUsage.recordBytes} + shifted.record_bytes`,
            fileBytes: sql`${storageUsage.fileBytes} + shifted.file_bytes`,
            files: sql`${storageUsage.files} + shifted.files`,
          })
          .from(shifted)
          .where(
            sql`${storageUsage.scope} = shifted.scope AND (shifted.record_bytes <> 0 OR shifted.files <> 0) AND ${recorded}`,
          ),
        countWrite(db, dayOf(now), recorded, writes),
        db
          .insert(productCounts)
          .select(sql`SELECT ${to.vaultId}, 1 WHERE ${recorded}`)
          .onConflictDoUpdate({
            target: productCounts.vaultId,
            set: { products: sql`${productCounts.products} + 1` },
          }),
        db
          .update(productCounts)
          .set({ products: sql`${productCounts.products} - 1` })
          .where(and(eq(productCounts.vaultId, from.vaultId), recorded)),
        db
          .insert(products)
          .select(
            sql`SELECT ${to.vaultId}, ${to.productId}, 1, ${to.keyVersion}, ${accountId}, ${nextChange(to.vaultId)}, ${now}, NULL, ${to.record} WHERE ${recorded}`,
          ),
        // 外した書類も、消す日を変えずに一緒に移す
        db
          .update(files)
          .set({ vaultId: to.vaultId, productId: to.productId, createdBy: accountId })
          .where(
            and(
              eq(files.vaultId, from.vaultId),
              eq(files.productId, from.productId),
              sql`${files.state} <> 'deleting'`,
              recorded,
            ),
          ),
        ...(event
          ? [
              access.addMovedOutEvent(
                d1,
                { ...event, vaultId: from.vaultId, accountId, createdAt: now },
                recorded,
              ),
            ]
          : []),
        // 移した先には、合図を持っていかない。相手が変わるため
        signals.remove(db, from, recorded),
        db
          .update(products)
          .set({
            version: sql`${products.version} + 1`,
            change: nextChange(from.vaultId),
            changedAt: now,
            deletedAt: now,
            record: null,
          })
          .where(
            and(eq(products.vaultId, from.vaultId), eq(products.id, from.productId), recorded),
          ),
      ]);
      return decided?.outcome ?? 'done';
    },
  };
}
