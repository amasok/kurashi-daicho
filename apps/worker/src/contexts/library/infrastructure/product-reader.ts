import { and, eq, isNotNull, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { AGENT_PAGE } from '../application/limits.ts';
import type { LiveProduct } from '../application/ports.ts';
import { latestChange, ONE_ROW, pageAfter } from './conditions.ts';
import { products } from './schema.ts';

const LIVE = sql`deleted_at IS NULL AND record IS NOT NULL`;
export const COLUMNS = {
  id: products.id,
  version: products.version,
  keyVersion: products.keyVersion,
  change: products.change,
  record: sql<string>`${products.record}`,
};

interface LivePage {
  readonly products: LiveProduct[];
  readonly more: boolean;
  readonly latest: number;
}

/**
 * エージェントに見せる製品を読む。だれが読めるかは、セッションの代わりに `readable` が決める。
 * どちらも、読めなければ undefined
 * @param readable その人が、その保管庫をまだ開けるかの条件。読む文に入れて、確かめた後の割り込みも断る
 */
export function productReader<Reader extends { readonly vaultId: string }>(
  d1: D1Database,
  readable: (reader: Reader, now: number) => SQL,
) {
  const db = drizzle(d1);

  return {
    /**
     * `after` より後に変わったもの。「消したもの」は、数える前に除く。
     * `latest` は、同じ時点の保管庫の、最後の変更の番号
     */
    async page(reader: Reader, after: number, now: number): Promise<LivePage | undefined> {
      const { vaultId } = reader;
      const page = pageAfter(vaultId, after, AGENT_PAGE, LIVE);
      const [[vault], rows, [latest]] = await db.batch([
        db
          .select({
            readable: sql<number>`${readable(reader, now)}`,
            latest: latestChange(vaultId),
          })
          .from(ONE_ROW),
        db
          .select(COLUMNS)
          .from(page.source)
          .innerJoin(products, page.joined)
          .where(and(page.fits, readable(reader, now)))
          .orderBy(products.change),
        db
          .select({
            change: sql<number>`coalesce((SELECT change FROM products WHERE vault_id = ${vaultId} AND ${LIVE} ORDER BY change DESC LIMIT 1), 0)`,
          })
          .from(ONE_ROW),
      ]);
      if (vault?.readable !== 1) return undefined;
      return {
        products: rows,
        more: (rows.at(-1)?.change ?? after) < (latest?.change ?? 0),
        latest: vault.latest,
      };
    },

    /** 「消したもの」も、消してあると分かる形で返す。完全に消したものと、ないものは null */
    async find(
      reader: Reader,
      id: string,
      now: number,
    ): Promise<(LiveProduct & { readonly deleted: boolean }) | null | undefined> {
      const [[vault], [product]] = await db.batch([
        db.select({ readable: sql<number>`${readable(reader, now)}` }).from(ONE_ROW),
        db
          .select({ ...COLUMNS, deletedAt: products.deletedAt })
          .from(products)
          .where(
            and(
              eq(products.vaultId, reader.vaultId),
              eq(products.id, id),
              isNotNull(products.record),
              readable(reader, now),
            ),
          ),
      ]);
      if (vault?.readable !== 1) return undefined;
      if (!product) return null;
      const { deletedAt, ...found } = product;
      return { ...found, deleted: deletedAt !== null };
    },
  };
}
