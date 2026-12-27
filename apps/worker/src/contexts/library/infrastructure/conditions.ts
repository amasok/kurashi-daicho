import { type SQL, sql } from 'drizzle-orm';
import type { OpenSession } from '../application/ports.ts';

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
}

/** 表を読まずに、式の値だけを選ぶとき */
export const ONE_ROW = sql`(SELECT 1)`;

/** 全体の使用量の行 */
export const ALL = 'all';

/** base64url (`=` なし) の文字列の、元のバイト数 */
export const byteLength = (text: SQL) => sql`(length(${text}) * 3 / 4)`;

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
