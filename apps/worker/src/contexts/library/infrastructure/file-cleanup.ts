import { ENCRYPTED_CHUNK_BYTES } from '@torisetsu/contract/library';
import { type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { DETACHED_FILE_LIFETIME, UPLOAD_LIFETIME } from '../application/limits.ts';
import { ALL } from './conditions.ts';
import {
  countOperation,
  DELETIONS_PER_DAY,
  type FileBucket,
  MAX_KEYS,
  type R2Limits,
} from './r2.ts';
import { fileChunks, files, r2Audit, storageUsage } from './schema.ts';

/** 1 回で「消している」にする数。1 日に R2 から消す数に合わせる */
const MAX_EXPIRED = MAX_KEYS * DELETIONS_PER_DAY;

/** 登録と、最後に断片の許可を出したときから、遅れた書き込みが届かなくなるまで待った */
const settled = (now: number) =>
  sql`(${files.createdAt} <= ${now - UPLOAD_LIFETIME} AND NOT EXISTS (SELECT 1 FROM file_chunks WHERE file_id = ${files.id} AND permitted_at > ${now - UPLOAD_LIFETIME}))`;

/** 製品に付かなかったもの、外して 30 日たったもの、保管庫がなくなったものを「消している」にする */
export async function expireFiles(d1: D1Database, now: number): Promise<void> {
  const db = drizzle(d1);
  const expired = db
    .select({ id: files.id })
    .from(files)
    .where(
      sql`(${files.state} = 'uploading' AND ${settled(now)}) OR (${files.state} = 'detached' AND ${files.deleteAt} <= ${now}) OR (${files.state} <> 'deleting' AND ${files.vaultId} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM vaults WHERE vaults.id = ${files.vaultId}))`,
    )
    .limit(MAX_EXPIRED);
  await db
    .update(files)
    .set({ state: 'deleting', deleteAt: null })
    .where(sql`${files.id} IN ${expired}`);
}

/**
 * 「消している」ファイルを R2 から消し、消せた分だけ行を消して使用量を減らす。
 * どこで止まっても、次の日に続きから行う。途中までの分は、使用量に数えたまま残る。
 *
 * 1 人の使用量がずれて引ききれなければ、0 にして進める。止めると、ほかの人のファイルも消えないため。
 * 全体の量は、少なく数えると R2 の枠を超えうるので、引ききれなければ失敗にする
 * @returns 引ききれない人がいたら true
 */
export async function deleteFiles(
  d1: D1Database,
  bucket: FileBucket,
  limits: R2Limits,
  now: number,
): Promise<boolean> {
  const db = drizzle(d1);
  let mismatched = false;
  const due = sql`${files.state} = 'deleting' AND ${settled(now)}`;
  for (let round = 0; round < DELETIONS_PER_DAY; round++) {
    // 断片の行がなくても、登録した数だけ消す。D1 を前の時点に戻すと、行だけがなくなることがあるため
    const [[found], [permit]] = await db.batch([
      db
        .select({
          ids: sql<string>`json_group_array(DISTINCT picked.id)`,
          keys: sql<string>`json_group_array(picked.id || '/' || numbers.key)`,
        })
        .from(
          sql`(SELECT ${files.id}, ${files.chunks}, sum(${files.chunks}) OVER (ORDER BY ${files.id}) AS total FROM ${files} WHERE ${due}) AS picked JOIN json_each(${NUMBERS}) AS numbers ON numbers.key < picked.chunks`,
        )
        .where(sql`picked.total <= ${MAX_KEYS}`),
      countOperation(db, 'delete', {
        limits,
        now,
        when: sql`EXISTS (SELECT 1 FROM ${files} WHERE ${due})`,
      }),
    ]);
    if (!permit || !found || found.ids === '[]') return mismatched;
    await bucket.delete(permit, JSON.parse(found.keys) as string[]);

    // 片付けが 2 つ重なり、その間に同じ ID が登録し直されていたら、新しい行は消さない
    const gone = sql`(SELECT ${files.id} FROM ${files} WHERE ${files.id} IN (SELECT value FROM json_each(${found.ids})) AND ${due})`;
    const released = sql`(SELECT scope, sum(bytes) AS bytes, count(*) AS files FROM (SELECT created_by AS scope, bytes FROM files WHERE id IN ${gone} UNION ALL SELECT ${ALL}, bytes FROM files WHERE id IN ${gone}) GROUP BY scope) AS gone`;
    const left = (used: SQL) =>
      sql`CASE WHEN gone.scope = ${ALL} THEN ${used} ELSE max(0, ${used}) END`;
    const [short] = await db.batch([
      db
        .select({ scope: storageUsage.scope })
        .from(storageUsage)
        .innerJoin(released, sql`gone.scope = ${storageUsage.scope}`)
        .where(sql`${storageUsage.fileBytes} < gone.bytes OR ${storageUsage.files} < gone.files`),
      db
        .update(storageUsage)
        .set({
          fileBytes: left(sql`${storageUsage.fileBytes} - gone.bytes`),
          files: left(sql`${storageUsage.files} - gone.files`),
        })
        .from(released)
        .where(sql`${storageUsage.scope} = gone.scope`),
      db.delete(files).where(sql`${files.id} IN ${gone}`),
    ]);
    mismatched ||= short.length > 0;
  }
  return mismatched;
}

/** 1 ファイルの断片の数の限り。見回りで見つけたものも、これより多いものは扱わない */
const MAX_CHUNKS = 100;
const NUMBERS = JSON.stringify(Array.from({ length: MAX_CHUNKS }, () => 0));
const KEY = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/(0|[1-9][0-9]?)$/;

/**
 * 見回り。R2 の一覧を 1,000 件だけ読み、D1 に行がないファイルを、持ち主のないものとして足して数える。
 * D1 を前の時点に戻したときなどにできる。本物かもしれないので、すぐには消さず、30 日後に消す。
 * @returns 数えていないものか、登録より大きいものが見つかったら true
 */
export async function auditBucket(
  d1: D1Database,
  bucket: FileBucket,
  limits: R2Limits,
  now: number,
): Promise<boolean> {
  const db = drizzle(d1);
  const [[audit], [permit]] = await db.batch([
    db.select({ position: r2Audit.position }).from(r2Audit),
    countOperation(db, 'list', { limits, now, when: sql`1` }),
  ]);
  if (!permit || !audit) return false;
  const { objects, more } = await bucket.list(permit, audit.position);

  const chunks = objects.flatMap(({ key, size }) => {
    const [, id, number] = KEY.exec(key) ?? [];
    return id === undefined ? [] : [[id, Number(number), size] as const];
  });
  // 登録したファイルは、登録した大きさで数えてある。持ち主のないものだけを、断片の行がないときに 1 回だけ数える
  const uncounted = sql`(SELECT found.value ->> 0 AS id, found.value ->> 1 AS number, found.value ->> 2 AS bytes FROM json_each(${JSON.stringify(chunks)}) AS found WHERE NOT EXISTS (SELECT 1 FROM file_chunks WHERE file_id = found.value ->> 0 AND number = found.value ->> 1) AND NOT EXISTS (SELECT 1 FROM files WHERE id = found.value ->> 0 AND vault_id IS NOT NULL)) AS uncounted`;
  // 登録より大きいもの。D1 を戻す前に、同じ ID を登録し直していたとき。数え足りないので知らせる
  const oversized = sql`EXISTS (SELECT 1 FROM json_each(${JSON.stringify(chunks)}) AS found JOIN ${files} ON ${files.id} = found.value ->> 0 WHERE ${files.vaultId} IS NOT NULL AND found.value ->> 2 > ${files.bytes} - (found.value ->> 1) * ${ENCRYPTED_CHUNK_BYTES})`;
  const [counted, [found]] = await db.batch([
    db
      .update(storageUsage)
      .set({
        fileBytes: sql`${storageUsage.fileBytes} + (SELECT sum(bytes) FROM ${uncounted})`,
        files: sql`${storageUsage.files} + (SELECT count(DISTINCT id) FROM ${uncounted} WHERE id NOT IN (SELECT id FROM files))`,
      })
      .where(sql`${storageUsage.scope} = ${ALL} AND EXISTS (SELECT 1 FROM ${uncounted})`)
      .returning({ scope: storageUsage.scope }),
    db.select({ oversized: sql<number>`${oversized}` }).from(r2Audit),
    db
      .insert(files)
      .select(
        sql`SELECT id, NULL, NULL, NULL, NULL, sum(bytes), max(number) + 1, 'detached', ${now}, ${now + DETACHED_FILE_LIFETIME} FROM ${uncounted} WHERE 1 GROUP BY id`,
      )
      .onConflictDoUpdate({
        target: files.id,
        set: {
          bytes: sql`${files.bytes} + excluded.bytes`,
          chunks: sql`max(${files.chunks}, excluded.chunks)`,
        },
      }),
    db.insert(fileChunks).select(sql`SELECT id, number, NULL, ${now}, 1 FROM ${uncounted}`),
    db
      .update(r2Audit)
      .set(more ? { position: objects.at(-1)?.key ?? '' } : { position: '', finishedAt: now }),
  ]);
  return counted.length > 0 || found?.oversized === 1 || chunks.length < objects.length;
}
