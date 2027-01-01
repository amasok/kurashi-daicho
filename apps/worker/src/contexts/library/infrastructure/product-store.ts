import type { SignalSchedule } from '@torisetsu/domain/reminder';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import { inPlace, type Slots } from '../../../shared/statements.ts';
import {
  DELETION_RESERVE,
  DETACHED_FILE_LIFETIME,
  MAX_PRODUCTS,
  MAX_RECORD_BYTES_TOTAL,
  PAGE,
  WRITE_ID_LIFETIME,
} from '../application/limits.ts';
import type {
  EraseRefusal,
  FileRefusal,
  ProductStore,
  ProductWrite,
  Refusal,
  SignalRefusal,
} from '../application/ports.ts';
import {
  type AccessConditions,
  ALL,
  byteLength,
  dayOf,
  firstUnmet,
  nextChange,
  latestChange,
  ONE_ROW,
  pageAfter,
  productsIn,
} from './conditions.ts';
import {
  files,
  productCounts,
  productMoves,
  products,
  productWriteCounts,
  productWrites,
  storageUsage,
} from './schema.ts';

/** 記録と同じ batch で書く、リマインダーの合図の文。reminder が組み立て、app/ が渡す */
export interface RecordSignals {
  readonly checks: (
    key: RecordKey,
    signal: Slots<SignalValues>,
  ) => readonly (readonly [SignalRefusal | 'daily-limit', SQL])[];
  readonly put: (
    db: DrizzleD1Database,
    key: RecordKey,
    signal: Slots<SignalValues>,
    when: SQL,
  ) => readonly BatchItem<'sqlite'>[];
  readonly remove: (db: DrizzleD1Database, key: RecordKey, when: SQL) => BatchItem<'sqlite'>;
}

interface RecordKey {
  readonly vaultId: string | SQL;
  readonly productId: string | SQL;
}

/** 合図の文に渡す値。合図がなければ、`schedule` は null */
export interface SignalValues {
  readonly schedule: string | null;
  readonly firstAt: number | null;
  readonly today: string;
  readonly writesPerDay: number;
}
export type SignalValuesOf = (schedule: SignalSchedule | undefined, now: number) => SignalValues;

/** @param writesPerDay アプリ全体で、1 日に製品を書ける回数 (docs/cost.md) */
export function productStore(
  d1: D1Database,
  access: AccessConditions,
  writesPerDay: number,
  signals: RecordSignals,
  signalValues: SignalValuesOf,
): ProductStore {
  const db = drizzle(d1);

  return {
    async put(session, write, now) {
      const at = inPlace(writeValues(session.accountId, write, writesPerDay, now));
      const signal = write.signal && inPlace(signalValues(write.signal, now));
      const { vaultOpenable, vaultWritable } = access;
      const statements = writeStatements(db, at, write.deleted, signals, signal, {
        ...{ vaultOpenable, vaultWritable },
        open: access.sessionOpen(session, now),
        writable: access.sessionWritable(session, now),
      });
      const [decided, blocked] = await db.batch(statements);
      return writeResult<never>(decided, blocked);
    },

    async list(session, vaultId, after, withMoves, now) {
      const readable = and(
        access.sessionOpen(session, now),
        access.vaultOpenable(session.accountId, vaultId),
      ) as SQL;
      const page = pageAfter(vaultId, after, PAGE);
      const [[vault], rows] = await db.batch([
        db
          .select({
            readable: sql<number>`${readable}`,
            latest: latestChange(vaultId),
            shared: sql<number>`${access.vaultShared(vaultId)}`,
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
            createdBy: products.createdBy,
            toVaultId: productMoves.toVaultId,
            toProductId: productMoves.toProductId,
          })
          .from(page.source)
          .innerJoin(products, page.joined)
          .leftJoin(
            productMoves,
            // 移した先を開けない人には、消したものと同じに返す
            sql`${products.record} IS NULL AND ${productMoves.vaultId} = ${products.vaultId} AND ${productMoves.productId} = ${products.id} AND ${access.vaultOpenable(session.accountId, sql`${productMoves.toVaultId}`)}`,
          )
          .where(and(page.fits, readable))
          .orderBy(products.change),
      ]);
      if (vault?.readable !== 1) return undefined;
      const found = rows.map(({ createdBy, toVaultId, toProductId, ...row }) => ({
        ...row,
        ...(vault.shared === 1 && { createdBy }),
        ...((vault.shared === 1 || withMoves) &&
          toVaultId !== null &&
          toProductId !== null && { movedTo: { vaultId: toVaultId, productId: toProductId } }),
      }));
      return { products: found, more: (rows.at(-1)?.change ?? after) < vault.latest };
    },

    async purge(session, product, version, now) {
      const { vaultId, productId } = product;
      const { accountId } = session;
      const current = currentProduct(product);
      const outcome = firstUnmet<'done' | Refusal | EraseRefusal>([
        ['unauthenticated', access.sessionOpen(session, now)],
        ['read-only', access.sessionWritable(session, now)],
        ['not-found', access.vaultOpenable(accountId, vaultId)],
        ['not-found', sql`EXISTS (${current(sql`1`)})`],
        ['done', current(sql`record IS NOT NULL`)],
        // 送り直しは、権限を下げられた後でも、消せていたと伝える
        ['view-only', access.vaultWritable(accountId, vaultId)],
        [
          'not-creator',
          access.vaultErasable(accountId, vaultId, current(sql`created_by = ${accountId}`)),
        ],
        // 外してから 30 日たっていない書類も、入れた人が戻せるので数える
        [
          'others-files',
          access.vaultErasable(
            accountId,
            vaultId,
            sql`NOT EXISTS (SELECT 1 FROM files AS theirs WHERE theirs.vault_id = ${vaultId} AND theirs.product_id = ${productId} AND theirs.state <> 'deleting' AND theirs.created_by IS NOT ${accountId})`,
          ),
        ],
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
        countWrite(db, dayOf(now), allowed),
        db
          .update(productCounts)
          .set({ products: sql`${productCounts.products} - 1` })
          .where(and(eq(productCounts.vaultId, vaultId), allowed)),
        db
          .update(files)
          .set({ state: 'deleting', deleteAt: null })
          .where(
            and(
              eq(files.vaultId, vaultId),
              eq(files.productId, productId),
              sql`${files.state} <> 'deleting'`,
              allowed,
            ),
          ),
        signals.remove(db, product, allowed),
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

    async usage(accountId) {
      const [usage] = await db.select().from(storageUsage).where(eq(storageUsage.scope, accountId));
      return usage ?? { recordBytes: 0, fileBytes: 0, files: 0 };
    },
  };
}

export type WriteValues = ReturnType<typeof writeValues>;

/** 製品を書く文に渡す値。変わらない数や印も、値として渡す */
export const writeValues = (
  accountId: string,
  write: ProductWrite,
  writesPerDay: number,
  now: number,
) => ({
  ...{ vaultId: write.vaultId, productId: write.productId, writeId: write.writeId, accountId },
  ...{ baseVersion: write.baseVersion, version: write.baseVersion + 1 },
  ...{ keyVersion: write.keyVersion, record: write.record },
  recordBytes: Math.floor((write.record.length * 3) / 4),
  fileIds: JSON.stringify(write.fileIds),
  ...{ now, today: dayOf(now), writesPerDay },
  deletedAt: write.deleted ? now : null,
  writeIdExpiresAt: now + WRITE_ID_LIFETIME,
  detachedUntil: now + DETACHED_FILE_LIFETIME,
  ...{ none: null, all: ALL, attached: 'attached', detached: 'detached' },
  maxProducts: MAX_PRODUCTS,
  maxBytes: MAX_RECORD_BYTES_TOTAL.perAccount,
  maxBytesInAll: MAX_RECORD_BYTES_TOTAL.all,
  // 消すことは、上限に達していてもできる
  deletionBytes: DELETION_RESERVE.perProduct,
  maxBytesToDelete: MAX_RECORD_BYTES_TOTAL.perAccount + DELETION_RESERVE.perAccount,
  maxBytesInAllToDelete: MAX_RECORD_BYTES_TOTAL.all + DELETION_RESERVE.all,
});

/** だれが製品を書けるか。画面はセッション、エージェントはトークンで決まる */
export interface WriteConditions<Reason extends string = never> extends Pick<
  AccessConditions,
  'vaultOpenable' | 'vaultWritable'
> {
  readonly open: SQL;
  /** それに加えて、書いてよい */
  readonly writable: SQL;
  /** ほかに、書く文で確かめること */
  readonly checks?: readonly (readonly [Reason, SQL])[];
  /** 書いたときだけ、一緒に数える文 */
  readonly count?: (when: SQL) => readonly BatchItem<'sqlite'>[];
}

/**
 * 製品を書く文。画面とエージェントで同じものを使い、だれが書けるかの条件だけを差し替える
 * @param sent 記録と一緒に書く合図
 */
export function writeStatements<Reason extends string = never>(
  db: DrizzleD1Database,
  at: Slots<WriteValues>,
  deleted: boolean,
  signals: RecordSignals,
  sent: Slots<SignalValues> | undefined,
  { open, writable, vaultOpenable, vaultWritable, checks = [], count }: WriteConditions<Reason>,
) {
  const { vaultId, productId, writeId, accountId, baseVersion, version } = at;
  const fileIds = sql`json_each(${at.fileIds})`;
  const current = currentProduct(at);
  const written = sql`SELECT version FROM product_writes WHERE vault_id = ${vaultId} AND product_id = ${productId} AND id = ${writeId}`;
  const owner = sql`coalesce((${current(sql`created_by`)}), ${accountId})`;
  const growth = sql`(${at.recordBytes} - coalesce((${current(byteLength(sql`record`))}), 0))`;
  const fits = (scope: SQL, limit: SQL) =>
    sql`coalesce((SELECT record_bytes FROM storage_usage WHERE scope = ${scope}), 0) + ${growth} <= ${limit}`;
  const fitsAll = (perAccount: SQL, inAll: SQL) =>
    sql`(${fits(owner, perAccount)} AND ${fits(at.all, inAll)})`;
  // 消すことは、上限に達していてもできる。もう消したものを書き直すのは、これに入れない
  const deleting = deleted ? sql`(${current(sql`deleted_at IS NULL`)})` : sql`0`;

  // ほかの人のもの、ほかの製品に付いているもの、消しているものは、ないものと同じにする
  const blocked = sql`(SELECT named.value AS id, usable.id IS NULL AS missing FROM ${fileIds} AS named LEFT JOIN files AS usable ON usable.id = named.value AND usable.vault_id = ${vaultId} AND usable.state <> 'deleting' AND (usable.product_id IS NULL OR usable.product_id = ${productId}) WHERE usable.id IS NULL OR (usable.state = 'uploading' AND (SELECT count(*) FROM file_chunks WHERE file_id = usable.id AND arrived = 1) < usable.chunks)) AS blocked`;
  const own = sql`${files.vaultId} = ${vaultId} AND ${files.productId} = ${productId}`;
  const named = sql`${files.id} IN (SELECT value FROM ${fileIds})`;

  // 消すときは、決まりが付いていても使わない
  const signal = deleted ? undefined : sent;
  const outcome = firstUnmet<'done' | Refusal | SignalRefusal | FileRefusal['refusal'] | Reason>([
    ['unauthenticated', open],
    ['read-only', writable],
    ['not-found', vaultOpenable(accountId, vaultId)],
    ['done', sql`(${written}) IS NOT ${version}`],
    ['write-id-reused', sql`NOT EXISTS (${written})`],
    // 権限を下げられる前に書けていた送信は、上の 'done' で、書けたと伝える
    ['view-only', vaultWritable(accountId, vaultId)],
    ['not-found', sql`${baseVersion} = 0 OR EXISTS (${current(sql`1`)})`],
    ['version-conflict', sql`coalesce((${current(sql`version`)}), 0) = ${baseVersion}`],
    ['version-conflict', sql`${baseVersion} = 0 OR (${current(sql`record IS NOT NULL`)})`],
    ['vault-key-changed', vaultOpenable(accountId, vaultId, at.keyVersion)],
    ['files-missing', sql`NOT EXISTS (SELECT 1 FROM ${blocked} WHERE missing)`],
    ['files-incomplete', sql`NOT EXISTS (SELECT 1 FROM ${blocked})`],
    ['too-many-products', sql`${baseVersion} > 0 OR ${productsIn(vaultId)} < ${at.maxProducts}`],
    [
      'storage-full',
      sql`${growth} <= 0 OR CASE WHEN ${deleting} THEN ${growth} <= ${at.deletionBytes} AND ${fitsAll(at.maxBytesToDelete, at.maxBytesInAllToDelete)} ELSE ${fitsAll(at.maxBytes, at.maxBytesInAll)} END`,
    ],
    ['daily-limit', sql`${deleting} OR ${writtenToday(at.today)} < ${at.writesPerDay}`],
    ...checks,
    ...(signal ? signals.checks(at, signal) : []),
  ]);

  // 1 つの batch は途中にほかの書き込みを挟まない。送信の ID の行が書けて、製品がまだ元の版の
  // ときだけ、続きを書く。送り直しでは版が進んでいるので、何も書かない
  const recorded = sql`(${written}) = ${version} AND coalesce((${current(sql`version`)}), 0) = ${baseVersion}`;
  // 付けたり外したりを繰り返して、D1 の書き込みの枠を使い切らせない。付け直しと外しは、
  // 4 個ごとに 1 回と数える
  const flipped = sql`(SELECT count(*) FROM files WHERE ${own} AND ${files.state} = CASE WHEN ${named} THEN 'detached' ELSE 'attached' END)`;
  return [
    db.select({ outcome }).from(ONE_ROW),
    db.select({ id: sql<string>`id`, missing: sql<number>`missing` }).from(blocked),
    db
      .insert(productWrites)
      .select(
        sql`SELECT ${vaultId}, ${productId}, ${writeId}, ${version}, ${at.writeIdExpiresAt} WHERE ${outcome} IS NULL`,
      ),
    db
      .insert(storageUsage)
      .select(sql`SELECT ${accountId}, 0, 0, 0 WHERE ${recorded}`)
      .onConflictDoNothing(),
    db
      .update(storageUsage)
      .set({ recordBytes: sql`${storageUsage.recordBytes} + ${growth}` })
      .where(sql`${storageUsage.scope} IN (${at.all}, ${owner}) AND ${recorded}`),
    countWrite(db, at.today, recorded, sql`1 + (${flipped} + 3) / 4`),
    ...(count?.(recorded) ?? []),
    ...(signal ? signals.put(db, at, signal, recorded) : []),
    ...(deleted ? [signals.remove(db, at, recorded)] : []),
    db
      .update(files)
      .set({ state: at.attached, productId, deleteAt: at.none })
      .where(sql`${named} AND ${files.state} <> 'attached' AND ${recorded}`),
    db
      .update(files)
      .set({ state: at.detached, deleteAt: at.detachedUntil })
      .where(sql`${own} AND ${files.state} = 'attached' AND NOT ${named} AND ${recorded}`),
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
        sql`SELECT ${vaultId}, ${productId}, ${version}, ${at.keyVersion}, ${accountId}, ${nextChange(vaultId)}, ${at.now}, ${at.deletedAt}, ${at.record} WHERE ${recorded}`,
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
  ] as const;
}

type Outcome<Reason> = 'done' | Refusal | SignalRefusal | FileRefusal['refusal'] | Reason;

/** 書けたか、断った理由。`writeStatements` の、はじめの 2 つの文の答えから決める */
export function writeResult<Reason extends string>(
  [decided]: readonly { readonly outcome: Outcome<Reason> | null }[],
  blockedFiles: readonly { readonly id: string; readonly missing: number }[],
): Exclude<Outcome<Reason>, FileRefusal['refusal']> | FileRefusal {
  const result = decided?.outcome ?? 'done';
  if (!isFileRefusal(result)) return result as Exclude<typeof result, FileRefusal['refusal']>;
  return {
    refusal: result,
    fileIds: blockedFiles
      .filter(({ missing }) => missing === (result === 'files-missing' ? 1 : 0))
      .map(({ id }) => id),
  };
}

const isFileRefusal = (result: string): result is FileRefusal['refusal'] =>
  result === 'files-missing' || result === 'files-incomplete';

export const countWrite = (
  db: DrizzleD1Database,
  today: string | SQL,
  when: SQL,
  writes = sql`1`,
) =>
  db
    .insert(productWriteCounts)
    .select(sql`SELECT ${today}, ${writes} WHERE ${when}`)
    .onConflictDoUpdate({
      target: productWriteCounts.day,
      set: { writes: sql`${productWriteCounts.writes} + excluded.writes` },
    });

/** いまの製品の行から値を選ぶ問い合わせ */
export function currentProduct({ vaultId, productId }: RecordKey) {
  return (value: SQL) =>
    sql`SELECT ${value} FROM products WHERE vault_id = ${vaultId} AND id = ${productId}`;
}

export function writtenToday(today: string | SQL): SQL {
  return sql`coalesce((SELECT writes FROM product_write_counts WHERE day = ${today}), 0)`;
}
