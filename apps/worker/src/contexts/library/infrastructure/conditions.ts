import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { OpenSession } from '../application/ports.ts';
import { products } from './schema.ts';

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
  readonly vaultOpenable: (accountId: string, vaultId: string | SQL, keyVersion?: number) => SQL;
  /** 保管庫に書ける。開けても「見るだけ」の人は書けない。書く文のすべてに入れる */
  readonly vaultWritable: (accountId: string, vaultId: string | SQL) => SQL;
  /**
   * 記録か書類を、すぐに完全に消せる。共有の保管庫では、入れた人によって変わる
   * @param isOwn 本人が入れたものか
   */
  readonly vaultErasable: (accountId: string, vaultId: string | SQL, isOwn: SQL) => SQL;
  /**
   * 記録を、保管庫の外へ移せる。`vaultErasable` と違い、オーナーのいない保管庫では、編集できる人なら移せる
   * @param isOwn 本人が入れたものか
   */
  readonly vaultMovable: (accountId: string, vaultId: string | SQL, isOwn: SQL) => SQL;
  /** ほかの人と使う保管庫か */
  readonly vaultShared: (vaultId: string) => SQL;
}

/** 表を読まずに、式の値だけを選ぶとき */
export const ONE_ROW = sql`(SELECT 1)`;

/** 保管庫の中で、最後に付けた変更の番号。「消したもの」の分も入る */
export const latestChange = (vaultId: string | SQL) =>
  sql<number>`(SELECT coalesce(max(latest.change), 0) FROM products AS latest WHERE latest.vault_id = ${vaultId})`;

/** 次に付ける変更の番号 */
export const nextChange = (vaultId: string): SQL => sql`${latestChange(vaultId)} + 1`;

/** 保管庫の記録の数。「消したもの」も入る */
export const productsIn = (vaultId: string | SQL) =>
  sql<number>`coalesce((SELECT counted.products FROM product_counts AS counted WHERE counted.vault_id = ${vaultId}), 0)`;

/** ほかのコンテキストの文に入れる、消していない記録の版。ないか、消してあれば NULL */
export const liveVersionOf = (vaultId: SQL, productId: SQL): SQL<number | null> =>
  sql`(SELECT live.version FROM products AS live WHERE live.vault_id = ${vaultId} AND live.id = ${productId} AND live.record IS NOT NULL AND live.deleted_at IS NULL)`;

/** 全体の使用量の行 */
export const ALL = 'all';

/** base64url (`=` なし) の文字列の、元のバイト数 */
export const byteLength = (text: SQL) => sql`(length(${text}) * 3 / 4)`;

/**
 * `after` より後の変更の、1 回に返す分。記録を読む前に大きさで切る。1 つ目は、大きさによらず入れる
 * @param only 数える前に除くものがあれば、その条件
 * @param listed 渡せば、この ID のものだけ。少ないので、変更の番号の索引ではなく、ID で 1 つずつ引く
 */
export function pageAfter(
  vaultId: string,
  after: number,
  size: { readonly products: number; readonly recordBytes: number },
  only = sql`1`,
  listed?: SQL,
) {
  const change = listed ? sql`+change` : sql`change`;
  const among = listed ? sql` AND id IN (${listed})` : sql``;
  return {
    source: sql`(SELECT sized.id, row_number() OVER (ORDER BY sized.change) AS position, sum(sized.bytes) OVER (ORDER BY sized.change) AS total FROM (SELECT id, change, coalesce(${byteLength(sql`record`)}, 0) AS bytes FROM products WHERE vault_id = ${vaultId} AND ${change} > ${after} AND ${only}${among} ORDER BY ${change} LIMIT ${size.products}) AS sized) AS page`,
    joined: and(eq(products.vaultId, vaultId), eq(products.id, sql`page.id`)),
    fits: sql`(page.position = 1 OR page.total <= ${size.recordBytes})`,
  };
}

/** 上から順に見て、はじめに成り立たなかったものの名前。すべて成り立てば NULL */
export const firstUnmet = <Name extends string>(checks: readonly (readonly [Name, SQL])[]) =>
  sql<Name | null>`CASE ${sql.join(
    // 名前はコードの中の決まった文字だけ。D1 が 1 つの文に渡せる値は 100 個までなので、値にしない
    checks.map(
      ([name, condition]) => sql`WHEN (${condition}) IS NOT TRUE THEN ${sql.raw(`'${name}'`)}`,
    ),
    sql` `,
  )} END`;

/** UTC の日付 */
export function dayOf(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}
