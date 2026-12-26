import { and, eq, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  DELETION_RESERVE,
  MAX_PRODUCTS,
  MAX_RECORD_BYTES_TOTAL,
  PAGE,
  WRITE_ID_LIFETIME,
} from '../application/limits.ts';
import type { OpenSession, ProductKey, ProductStore, Refusal } from '../application/ports.ts';
import {
  productCounts,
  products,
  productWriteCounts,
  productWrites,
  storageUsage,
} from './schema.ts';

/**
 * だれが保管庫を開けるかの条件。identity と vault の表を読むので、それぞれのコンテキストが
 * 組み立て、app/ が渡す。書く文に入れて、確かめた後の割り込みも断る。
 */
export interface AccessConditions {
  /** 開いたセッションが、まだ使える */
  readonly sessionOpen: (session: OpenSession, now: number) => SQL;
  /** それに加えて、書いてよいアカウント */
  readonly sessionWritable: (session: OpenSession, now: number) => SQL;
  /** @param keyVersion 渡せば、保管庫のいまの鍵の版と同じことも確かめる */
  readonly vaultOpenable: (accountId: string, vaultId: string, keyVersion?: number) => SQL;
}

/** 表を読まずに、式の値だけを選ぶとき */
const ONE_ROW = sql`(SELECT 1)`;

/** 全体の使用量の行 */
export const ALL = 'all';

/** base64url (`=` なし) の文字列の、元のバイト数 */
export const byteLength = (text: SQL) => sql`(length(${text}) * 3 / 4)`;

/** 上から順に見て、はじめに成り立たなかったものの名前。すべて成り立てば NULL */
const firstUnmet = <Name extends string>(checks: readonly (readonly [Name, SQL])[]) =>
  sql<Name | null>`CASE ${sql.join(
    // 名前はコードの中の決まった文字だけ。D1 が 1 つの文に渡せる値は 100 個までなので、値にしない
    checks.map(
      ([name, condition]) => sql`WHEN (${condition}) IS NOT TRUE THEN ${sql.raw(`'${name}'`)}`,
    ),
    sql` `,
  )} END`;

/** @param writesPerDay アプリ全体で、1 日に製品を書ける回数 (docs/cost.md) */
export function productStore(
  d1: D1Database,
  access: AccessConditions,
  writesPerDay: number,
): ProductStore {
  const db = drizzle(d1);

  const countWrite = (now: number, when: SQL) =>
    db
      .insert(productWriteCounts)
      .select(sql`SELECT ${dayOf(now)}, 1 WHERE ${when}`)
      .onConflictDoUpdate({
        target: productWriteCounts.day,
        set: { writes: sql`${productWriteCounts.writes} + 1` },
      });

  return {
    async list(session, vaultId, after, now) {
      const readable = and(
        access.sessionOpen(session, now),
        access.vaultOpenable(session.accountId, vaultId),
      ) as SQL;
      // 記録を読む前に、返す分を大きさで切る
      const page = sql`SELECT sized.id, row_number() OVER (ORDER BY sized.change) AS position, sum(sized.bytes) OVER (ORDER BY sized.change) AS total FROM (SELECT id, change, coalesce(${byteLength(sql`record`)}, 0) AS bytes FROM products WHERE vault_id = ${vaultId} AND change > ${after} ORDER BY change LIMIT ${PAGE.products}) AS sized`;
      const [[vault], rows] = await db.batch([
        db
          .select({
            readable: sql<number>`${readable}`,
            latest: sql<number>`(SELECT coalesce(max(change), 0) FROM products WHERE vault_id = ${vaultId})`,
          })
          .from(ONE_ROW),
        db
          .select({
            id: products.id,
            version: products.version,
            keyVersion: products.keyVersion,
            change: products.change,
            changedAt: products.changedAt,
            deletedAt: products.deletedAt,
            record: products.record,
          })
          .from(sql`(${page}) AS page`)
          .innerJoin(products, and(eq(products.vaultId, vaultId), eq(products.id, sql`page.id`)))
          .where(and(sql`(page.position = 1 OR page.total <= ${PAGE.recordBytes})`, readable))
          .orderBy(products.change),
      ]);
      if (vault?.readable !== 1) return undefined;
      return { products: rows, more: (rows.at(-1)?.change ?? after) < vault.latest };
    },

    async put(session, write, now) {
      const { vaultId, productId, writeId, baseVersion, keyVersion, record, deleted } = write;
      const { accountId } = session;
      const version = baseVersion + 1;
      const current = currentProduct(write);
      const written = sql`SELECT version FROM product_writes WHERE vault_id = ${vaultId} AND product_id = ${productId} AND id = ${writeId}`;
      const owner = sql`coalesce((${current(sql`created_by`)}), ${accountId})`;
      const growth = sql`(${Math.floor((record.length * 3) / 4)} - coalesce((${current(byteLength(sql`record`))}), 0))`;
      const fits = (scope: SQL, limit: number) =>
        sql`coalesce((SELECT record_bytes FROM storage_usage WHERE scope = ${scope}), 0) + ${growth} <= ${limit}`;
      const fitsAll = (reserve = { perAccount: 0, all: 0 }) =>
        sql`(${fits(owner, MAX_RECORD_BYTES_TOTAL.perAccount + reserve.perAccount)} AND ${fits(sql`${ALL}`, MAX_RECORD_BYTES_TOTAL.all + reserve.all)})`;
      // 消すことは、上限に達していてもできる。もう消したものを書き直すのは、これに入れない
      const deleting = deleted ? sql`(${current(sql`deleted_at IS NULL`)})` : sql`0`;

      const outcome = firstUnmet<'done' | Refusal>([
        ['unauthenticated', access.sessionOpen(session, now)],
        ['read-only', access.sessionWritable(session, now)],
        ['not-found', access.vaultOpenable(accountId, vaultId)],
        ['done', sql`(${written}) IS NOT ${version}`],
        ['write-id-reused', sql`NOT EXISTS (${written})`],
        ['not-found', sql`${baseVersion} = 0 OR EXISTS (${current(sql`1`)})`],
        ['version-conflict', sql`coalesce((${current(sql`version`)}), 0) = ${baseVersion}`],
        ['version-conflict', sql`${baseVersion} = 0 OR (${current(sql`record IS NOT NULL`)})`],
        ['vault-key-changed', access.vaultOpenable(accountId, vaultId, keyVersion)],
        [
          'too-many-products',
          sql`${baseVersion} > 0 OR coalesce((SELECT products FROM product_counts WHERE vault_id = ${vaultId}), 0) < ${MAX_PRODUCTS}`,
        ],
        [
          'storage-full',
          sql`${growth} <= 0 OR CASE WHEN ${deleting} THEN ${growth} <= ${DELETION_RESERVE.perProduct} AND ${fitsAll(DELETION_RESERVE)} ELSE ${fitsAll()} END`,
        ],
        ['daily-limit', sql`${deleting} OR ${writtenToday(now)} < ${writesPerDay}`],
      ]);

      // 1 つの batch は途中にほかの書き込みを挟まない。送信の ID の行が書けて、製品がまだ元の版の
      // ときだけ、続きを書く。送り直しでは版が進んでいるので、何も書かない
      const recorded = sql`(${written}) = ${version} AND coalesce((${current(sql`version`)}), 0) = ${baseVersion}`;
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .insert(productWrites)
          .select(
            sql`SELECT ${vaultId}, ${productId}, ${writeId}, ${version}, ${now + WRITE_ID_LIFETIME} WHERE ${outcome} IS NULL`,
          ),
        db
          .insert(storageUsage)
          .select(sql`SELECT ${accountId}, 0 WHERE ${recorded}`)
          .onConflictDoNothing(),
        db
          .update(storageUsage)
          .set({ recordBytes: sql`${storageUsage.recordBytes} + ${growth}` })
          .where(sql`${storageUsage.scope} IN (${ALL}, ${owner}) AND ${recorded}`),
        countWrite(now, recorded),
        db
          .insert(productCounts)
          .select(sql`SELECT ${vaultId}, 1 WHERE ${baseVersion} = 0 AND ${recorded}`)
          .onConflictDoUpdate({
            target: productCounts.vaultId,
            set: { products: sql`${productCounts.products} + 1` },
          }),
        db
          .insert(products)
          .select(
            sql`SELECT ${vaultId}, ${productId}, ${version}, ${keyVersion}, ${accountId}, ${nextChange(vaultId)}, ${now}, ${deleted ? now : null}, ${record} WHERE ${recorded}`,
          )
          .onConflictDoUpdate({
            target: [products.vaultId, products.id],
            set: {
              version: sql`excluded.version`,
              keyVersion: sql`excluded.key_version`,
              change: sql`excluded.change`,
              changedAt: sql`excluded.changed_at`,
              // 消したものを書き直しても、戻せる日数は延びない
              deletedAt: sql`CASE WHEN excluded.deleted_at IS NOT NULL THEN coalesce(${products.deletedAt}, excluded.deleted_at) END`,
              record: sql`excluded.record`,
            },
          }),
      ]);
      return decided?.outcome ?? 'done';
    },

    async purge(session, product, version, now) {
      const { vaultId, productId } = product;
      const { accountId } = session;
      const current = currentProduct(product);
      const outcome = firstUnmet<'done' | Refusal>([
        ['unauthenticated', access.sessionOpen(session, now)],
        ['read-only', access.sessionWritable(session, now)],
        ['not-found', access.vaultOpenable(accountId, vaultId)],
        ['not-found', sql`EXISTS (${current(sql`1`)})`],
        ['done', current(sql`record IS NOT NULL`)],
        ['version-conflict', current(sql`version = ${version} AND deleted_at IS NOT NULL`)],
      ]);
      // 製品を書くのは最後にする。それまで条件は変わらない
      const allowed = sql`${outcome} IS NULL`;
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .update(storageUsage)
          .set({
            recordBytes: sql`${storageUsage.recordBytes} - (${current(byteLength(sql`record`))})`,
          })
          .where(
            sql`${storageUsage.scope} IN (${ALL}, (${current(sql`created_by`)})) AND ${allowed}`,
          ),
        countWrite(now, allowed),
        db
          .update(productCounts)
          .set({ products: sql`${productCounts.products} - 1` })
          .where(and(eq(productCounts.vaultId, vaultId), allowed)),
        db
          .update(products)
          .set({
            version: sql`${products.version} + 1`,
            change: nextChange(vaultId),
            changedAt: now,
            record: null,
          })
          .where(and(eq(products.vaultId, vaultId), eq(products.id, productId), allowed)),
      ]);
      return decided?.outcome ?? 'done';
    },

    async recordBytes(accountId) {
      const [usage] = await db.select().from(storageUsage).where(eq(storageUsage.scope, accountId));
      return usage?.recordBytes ?? 0;
    },
  };
}

/** いまの製品の行から値を選ぶ問い合わせ */
function currentProduct({ vaultId, productId }: ProductKey) {
  return (value: SQL) =>
    sql`SELECT ${value} FROM products WHERE vault_id = ${vaultId} AND id = ${productId}`;
}

function nextChange(vaultId: string): SQL {
  return sql`(SELECT coalesce(max(latest.change), 0) + 1 FROM products AS latest WHERE latest.vault_id = ${vaultId})`;
}

function writtenToday(now: number): SQL {
  return sql`coalesce((SELECT writes FROM product_write_counts WHERE day = ${dayOf(now)}), 0)`;
}

/** UTC の日付 */
export function dayOf(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}
