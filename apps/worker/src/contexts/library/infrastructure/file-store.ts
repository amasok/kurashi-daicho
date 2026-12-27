import { ENCRYPTED_CHUNK_BYTES } from '@torisetsu/contract/library';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { MAX_FILES_PER_ACCOUNT } from '../application/limits.ts';
import type { ChunkKey, FileRefusalReason, FileStore } from '../application/ports.ts';
import { type AccessConditions, ALL, firstUnmet, ONE_ROW } from './conditions.ts';
import { countOperation, type FileBucket, type R2Limits, underDailyLimit } from './r2.ts';
import { fileChunks, files, storageUsage } from './schema.ts';

export interface FileSettings extends R2Limits {
  /** 全体で置ける量 (バイト) */
  readonly totalBytes: number;
  /** 切ると、新しいファイルと断片を受け付けない。D1 を前の時点に戻したときに使う (docs/release.md) */
  readonly uploadsEnabled: boolean;
}

type Outcome = 'done' | FileRefusalReason;

export function fileStore(
  d1: D1Database,
  access: AccessConditions,
  bucket: FileBucket,
  settings: FileSettings,
): FileStore {
  const db = drizzle(d1);
  const uploadsEnabled = sql.raw(settings.uploadsEnabled ? '1' : '0');

  return {
    async register(session, { vaultId, fileId, bytes }, now) {
      const { accountId } = session;
      const registrationId = crypto.randomUUID();
      const usage = (column: SQL, scope: string) =>
        sql`coalesce((SELECT ${column} FROM storage_usage WHERE scope = ${scope}), 0)`;
      const outcome = firstUnmet<Outcome>([
        ['unauthenticated', access.sessionOpen(session, now)],
        ['read-only', access.sessionWritable(session, now)],
        ['not-found', access.vaultOpenable(accountId, vaultId)],
        ['view-only', access.vaultWritable(accountId, vaultId)],
        [
          'done',
          sql`NOT EXISTS (SELECT 1 FROM files WHERE id = ${fileId} AND vault_id = ${vaultId} AND created_by = ${accountId} AND bytes = ${bytes} AND state <> 'deleting')`,
        ],
        ['file-id-taken', sql`NOT EXISTS (SELECT 1 FROM files WHERE id = ${fileId})`],
        ['uploads-paused', uploadsEnabled],
        [
          'file-storage-full',
          sql`${usage(sql`file_bytes`, ALL)} + ${bytes} <= ${settings.totalBytes} AND ${usage(sql`file_bytes`, accountId)} + ${bytes} <= ${MAX_FILES_PER_ACCOUNT.bytes} AND ${usage(sql`files`, accountId)} < ${MAX_FILES_PER_ACCOUNT.files}`,
        ],
      ]);
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .insert(files)
          .select(
            sql`SELECT ${fileId}, ${vaultId}, ${accountId}, NULL, ${registrationId}, ${bytes}, ${Math.ceil(bytes / ENCRYPTED_CHUNK_BYTES)}, 'uploading', ${now}, NULL WHERE ${outcome} IS NULL`,
          ),
        db
          .insert(storageUsage)
          .select(
            sql`SELECT scopes.value, 0, ${bytes}, 1 FROM json_each(${JSON.stringify([ALL, accountId])}) AS scopes WHERE EXISTS (SELECT 1 FROM files WHERE id = ${fileId} AND registration_id = ${registrationId})`,
          )
          .onConflictDoUpdate({
            target: storageUsage.scope,
            set: {
              fileBytes: sql`${storageUsage.fileBytes} + excluded.file_bytes`,
              files: sql`${storageUsage.files} + 1`,
            },
          }),
      ]);
      return decided?.outcome ?? 'done';
    },

    async status(session, fileId, now) {
      const [found] = await db
        .select({
          chunks: files.chunks,
          arrived: sql<string>`(SELECT json_group_array(number) FROM (SELECT number FROM file_chunks WHERE file_id = ${fileId} AND arrived = 1 ORDER BY number))`,
        })
        .from(files)
        .where(
          and(
            eq(files.id, fileId),
            eq(files.createdBy, session.accountId),
            sql`${files.state} <> 'deleting'`,
            access.sessionOpen(session, now),
            access.vaultOpenable(session.accountId, sql`${files.vaultId}`),
          ),
        );
      return found && { ...found, arrived: JSON.parse(found.arrived) as number[] };
    },

    async putChunk(session, chunk, bytes, body, now) {
      const { fileId, number } = chunk;
      const { accountId } = session;
      const permitId = crypto.randomUUID();
      const { is, value } = currentFile(fileId);
      const expected = sql`(${value(sql`CASE WHEN ${number} < chunks - 1 THEN ${ENCRYPTED_CHUNK_BYTES} ELSE bytes - (chunks - 1) * ${ENCRYPTED_CHUNK_BYTES} END`)})`;
      const outcome = firstUnmet<Outcome>([
        ['unauthenticated', access.sessionOpen(session, now)],
        ['read-only', access.sessionWritable(session, now)],
        [
          'not-found',
          is(sql`created_by = ${accountId} AND state <> 'deleting' AND ${number} < chunks`),
        ],
        ['not-found', access.vaultOpenable(accountId, sql`(${value(sql`vault_id`)})`)],
        ['view-only', access.vaultWritable(accountId, sql`(${value(sql`vault_id`)})`)],
        ['wrong-length', sql`${expected} = ${bytes}`],
        [
          'done',
          sql`NOT EXISTS (SELECT 1 FROM file_chunks WHERE file_id = ${fileId} AND number = ${number} AND arrived = 1)`,
        ],
        ['not-found', is(sql`state = 'uploading'`)],
        ['uploads-paused', uploadsEnabled],
        ['daily-limit', underDailyLimit('put', settings, now)],
      ]);
      // 回数を増やせたときだけ、許可が返る
      const [[decided], , [permit]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .insert(fileChunks)
          .select(sql`SELECT ${fileId}, ${number}, ${permitId}, ${now}, 0 WHERE ${outcome} IS NULL`)
          .onConflictDoUpdate({
            target: [fileChunks.fileId, fileChunks.number],
            set: { permitId, permittedAt: now },
          }),
        countOperation(
          db,
          'put',
          {
            limits: settings,
            now,
            when: sql`EXISTS (SELECT 1 FROM file_chunks WHERE file_id = ${fileId} AND number = ${number} AND permit_id = ${permitId})`,
          },
          { key: keyOf(chunk), bytes: expected },
        ),
      ]);
      if (!permit) return decided?.outcome ?? 'upload-failed';
      try {
        if (!(await bucket.put(permit, body))) return 'upload-failed';
      } catch {
        // 途中で切れたのか、R2 の失敗なのかは分からない。回数も使用量も減らさない
        return 'upload-failed';
      }
      // 後から出した許可があれば、そちらが届くのを待つ
      const arrived = await db
        .update(fileChunks)
        .set({ arrived: 1 })
        .where(
          and(
            eq(fileChunks.fileId, fileId),
            eq(fileChunks.number, number),
            eq(fileChunks.permitId, permitId),
          ),
        )
        .returning({ number: fileChunks.number });
      return arrived.length === 1 ? 'done' : 'upload-failed';
    },

    async readChunk(session, chunk, now) {
      const { fileId, number } = chunk;
      const { is, value } = currentFile(fileId);
      const outcome = firstUnmet<FileRefusalReason>([
        ['unauthenticated', access.sessionOpen(session, now)],
        ['not-found', is(sql`state = 'attached' AND ${number} < chunks`)],
        ['not-found', access.vaultOpenable(session.accountId, sql`(${value(sql`vault_id`)})`)],
        ['daily-limit', underDailyLimit('get', settings, now)],
      ]);
      const [[decided], [permit]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        countOperation(
          db,
          'get',
          { limits: settings, now, when: sql`${outcome} IS NULL` },
          { key: keyOf(chunk), bytes: sql`0` },
        ),
      ]);
      if (!permit) return decided?.outcome ?? 'daily-limit';
      return (await bucket.get(permit)) ?? 'not-found';
    },

    async remove(session, fileId, now) {
      const { accountId } = session;
      const { is, value } = currentFile(fileId);
      const outcome = firstUnmet<Outcome>([
        ['unauthenticated', access.sessionOpen(session, now)],
        ['read-only', access.sessionWritable(session, now)],
        ['not-found', access.vaultOpenable(accountId, sql`(${value(sql`vault_id`)})`)],
        ['view-only', access.vaultWritable(accountId, sql`(${value(sql`vault_id`)})`)],
        ['not-found', is(sql`state <> 'uploading' OR created_by = ${accountId}`)],
        ['done', is(sql`state <> 'deleting'`)],
        ['file-in-use', is(sql`state <> 'attached'`)],
        [
          'not-creator',
          access.vaultErasable(
            accountId,
            sql`(${value(sql`vault_id`)})`,
            is(sql`created_by = ${accountId}`),
          ),
        ],
      ]);
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .update(files)
          .set({ state: 'deleting', deleteAt: null })
          .where(and(eq(files.id, fileId), sql`${outcome} IS NULL`)),
      ]);
      return decided?.outcome ?? 'done';
    },
  };
}

function currentFile(fileId: string) {
  return {
    is: (condition: SQL) =>
      sql`EXISTS (SELECT 1 FROM files WHERE id = ${fileId} AND (${condition}))`,
    value: (column: SQL) => sql`SELECT ${column} FROM files WHERE id = ${fileId}`,
  };
}

/** R2 の名前 */
const keyOf = ({ fileId, number }: ChunkKey) => sql`${`${fileId}/${String(number)}`}`;
