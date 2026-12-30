import { and, eq, isNotNull, type SQL, sql } from 'drizzle-orm';
import {
  type Asked,
  reusable,
  send,
  sendTogether,
  type Shape,
  type Slots,
  type ValuesOf,
} from '../../../shared/statements.ts';
import { AGENT_PAGE } from '../application/limits.ts';
import type { ChosenProduct, LiveProduct } from '../application/ports.ts';
import { byteLength, latestChange, ONE_ROW, pageAfter } from './conditions.ts';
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

interface Position {
  readonly vaultId: string;
  readonly after: number;
  readonly products: number;
  readonly recordBytes: number;
}

/**
 * エージェントに見せる製品を読む。だれが読めるかは、セッションの代わりに `readable` が決める。
 * どちらも、読めなければ undefined。文を使い回すので、読み込んだときに 1 度だけ呼び、要求ごとのものは
 * 後から渡す
 * @param readable その人が、その保管庫をまだ開けるかの条件。読む文に入れて、確かめた後の割り込みも断る
 */
export function productReader<Agent extends ValuesOf<Agent>, Form extends Shape>(
  readable: (agent: Slots<Agent>, shape: Form) => SQL,
) {
  const readPage = reusable<{ agent: Agent; page: Position }, Form>()((db, at, shape) => {
    const { vaultId } = at.page;
    const page = pageAfter(vaultId, at.page.after, at.page, LIVE);
    return [
      db
        .select({
          readable: sql<number>`${readable(at.agent, shape)}`,
          latest: latestChange(vaultId),
        })
        .from(ONE_ROW),
      db
        .select(COLUMNS)
        .from(page.source)
        .innerJoin(products, page.joined)
        .where(and(page.fits, readable(at.agent, shape)))
        .orderBy(products.change),
      db
        .select({
          change: sql<number>`coalesce((SELECT change FROM products WHERE vault_id = ${vaultId} AND ${LIVE} ORDER BY change DESC LIMIT 1), 0)`,
        })
        .from(ONE_ROW),
    ];
  });

  const readOne = reusable<{ agent: Agent; key: { vaultId: string; id: string } }, Form>()(
    (db, { agent, key }, shape) => [
      db.select({ readable: sql<number>`${readable(agent, shape)}` }).from(ONE_ROW),
      db
        .select({ ...COLUMNS, deletedAt: products.deletedAt })
        .from(products)
        .where(
          and(
            eq(products.vaultId, key.vaultId),
            eq(products.id, key.id),
            isNotNull(products.record),
            readable(agent, shape),
          ),
        ),
    ],
  );

  const readVault = reusable<{ agent: Agent; vault: { vaultId: string } }, Form>()(
    (db, { agent, vault }, shape) => [
      db
        .select({
          readable: sql<number>`${readable(agent, shape)}`,
          latest: latestChange(vault.vaultId),
        })
        .from(ONE_ROW),
    ],
  );

  const readChosen = reusable<
    { agent: Agent; list: { vaultId: string; ids: string; recordBytes: number } },
    Form
  >()((db, { agent, list }, shape) => [
    db
      .select({
        id: products.id,
        version: products.version,
        keyVersion: products.keyVersion,
        change: products.change,
        deletedAt: products.deletedAt,
        isPurged: sql<number>`${products.record} IS NULL`,
        record: sql<
          string | null
        >`CASE WHEN sized.position = 1 OR sized.total <= ${list.recordBytes} THEN ${products.record} END`,
      })
      .from(
        // 渡せる値は 100 個までなので、ID は 1 つの JSON にする
        sql`(SELECT asked.value AS id, row_number() OVER (ORDER BY asked.key) AS position, sum(coalesce(${byteLength(sql`stored.record`)}, 0)) OVER (ORDER BY asked.key) AS total FROM json_each(${list.ids}) AS asked CROSS JOIN products AS stored WHERE stored.vault_id = ${list.vaultId} AND stored.id = asked.value) AS sized`,
      )
      .innerJoin(products, and(eq(products.vaultId, list.vaultId), eq(products.id, sql`sized.id`)))
      .where(readable(agent, shape))
      .orderBy(sql`sized.position`),
  ]);

  return <Reader extends { readonly vaultId: string }>(
    d1: D1Database,
    asked: Asked<Reader, Agent, Form>,
  ) => ({
    /**
     * `after` より後に変わったもの。「消したもの」は、数える前に除く。
     * `latest` は、同じ時点の保管庫の、最後の変更の番号
     */
    async page(reader: Reader, after: number, now: number): Promise<LivePage | undefined> {
      const { shape, values: agent } = asked(reader, now);
      const { vaultId } = reader;
      const [[vault], rows, [latest]] = await send(
        d1,
        readPage(shape, { agent, page: { vaultId, after, ...AGENT_PAGE } }),
      );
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
      const { shape, values: agent } = asked(reader, now);
      const { vaultId } = reader;
      const [[vault], [product]] = await send(d1, readOne(shape, { agent, key: { vaultId, id } }));
      if (vault?.readable !== 1) return undefined;
      if (!product) return null;
      const { deletedAt, ...found } = product;
      return { ...found, deleted: deletedAt !== null };
    },

    /**
     * 渡した ID のものを、並びごとに、渡した順に読む。ないものは返さず、完全に消したものは返す。`latest` は、同じ時点の
     * 保管庫の、最後の変更の番号
     * @param lists `recordBytes` を超えた分は、`record` を `too-much` にする。1 つ目は、大きさによらず入れる
     */
    async choose(
      reader: Reader,
      lists: readonly { readonly ids: readonly string[]; readonly recordBytes?: number }[],
      now: number,
    ): Promise<{ lists: ChosenProduct[][]; latest: number } | undefined> {
      const { shape, values: agent } = asked(reader, now);
      const { vaultId } = reader;
      const [[[vault]], ...found] = await sendTogether(d1, [
        readVault(shape, { agent, vault: { vaultId } }),
        ...lists.map(({ ids, recordBytes = Number.MAX_SAFE_INTEGER }) =>
          readChosen(shape, {
            ...{ agent, list: { vaultId, recordBytes, ids: JSON.stringify(ids) } },
          }),
        ),
      ]);
      if (vault?.readable !== 1) return undefined;
      return {
        lists: found.map(([rows]) =>
          rows.map(({ deletedAt, isPurged, record, ...row }) => ({
            ...row,
            deleted: deletedAt !== null,
            record: isPurged === 1 ? null : (record ?? 'too-much'),
          })),
        ),
        latest: vault.latest,
      };
    },
  });
}
