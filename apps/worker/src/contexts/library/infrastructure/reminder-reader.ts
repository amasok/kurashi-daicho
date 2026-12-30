import { and, eq, isNotNull, type SQL, sql } from 'drizzle-orm';
import {
  type Asked,
  reusable,
  send,
  type Shape,
  type Slots,
  type ValuesOf,
} from '../../../shared/statements.ts';
import { AGENT_PAGE } from '../application/limits.ts';
import type { LiveProduct } from '../application/ports.ts';
import { byteLength, latestChange, ONE_ROW } from './conditions.ts';
import { COLUMNS } from './product-reader.ts';
import { products } from './schema.ts';

/** 記録と、その合図。合図がなければ、どちらも null */
type LiveReminder = LiveProduct & {
  /** 決まりの JSON */
  readonly signal: string | null;
  readonly doneThrough: number | null;
};

const SIGNAL_COLUMNS = {
  signal: sql<string | null>`page.schedule`,
  doneThrough: sql<number | null>`page.done_through`,
};

/**
 * エージェントに見せるリマインダーを読む。合図のある記録だけを、`productReader` と同じ量ずつ返す。
 * 合図は少ないので、保管庫の記録をすべて見ずに、合図から記録を 1 つずつ引く。引くのは 1 度だけにする。
 * 文を使い回すので、読み込んだときに 1 度だけ呼び、要求ごとのものは後から渡す
 * @param readable `productReader` と同じ
 * @param signalsIn その保管庫の合図の `record_id`・`schedule`・`done_through` を選ぶ問い合わせ。reminder が組み立て、app/ が渡す
 */
export function reminderReader<Agent extends ValuesOf<Agent>, Form extends Shape>(
  readable: (agent: Slots<Agent>, shape: Form) => SQL,
  signalsIn: (vaultId: SQL) => SQL,
) {
  const readPage = reusable<
    {
      agent: Agent;
      page: { vaultId: string; after: number; limit: number; recordBytes: number };
    },
    Form
  >()((db, { agent, page: { vaultId, after, limit, recordBytes } }, shape) => {
    // 続きがあるかを見るために、1 つ多く選ぶ。読む行を減らすため、記録も一緒に選び、窓関数は 1 つにする
    const chosen = sql`(SELECT live.id, live.version, live.key_version, live.change, live.record, held.schedule, held.done_through FROM (${signalsIn(vaultId)}) AS held CROSS JOIN products AS live WHERE live.vault_id = ${vaultId} AND live.id = held.record_id AND live.change > ${after} AND live.deleted_at IS NULL AND live.record IS NOT NULL ORDER BY live.change LIMIT ${limit})`;
    const page = sql`(SELECT chosen.*, sum(${byteLength(sql`chosen.record`)}) OVER (ORDER BY chosen.change ROWS UNBOUNDED PRECEDING) AS total FROM ${chosen} AS chosen) AS page`;
    // 大きさを超えた記録は、D1 から受け取らない。1 つ目は、大きさによらず返す
    const fits = sql`(page.total <= ${recordBytes} OR page.total = ${byteLength(sql`page.record`)})`;
    return [
      db
        .select({
          readable: sql<number>`${readable(agent, shape)}`,
          latest: latestChange(vaultId),
        })
        .from(ONE_ROW),
      db
        .select({
          id: sql<string>`page.id`,
          version: sql<number>`page.version`,
          keyVersion: sql<number>`page.key_version`,
          change: sql<number>`page.change`,
          record: sql<string | null>`CASE WHEN ${fits} THEN page.record END`,
          ...SIGNAL_COLUMNS,
        })
        .from(page)
        .where(readable(agent, shape))
        .orderBy(sql`page.change`),
    ];
  });

  const readOne = reusable<{ agent: Agent; key: { vaultId: string; id: string } }, Form>()(
    (db, { agent, key }, shape) => [
      db.select({ readable: sql<number>`${readable(agent, shape)}` }).from(ONE_ROW),
      db
        .select({ ...COLUMNS, deletedAt: products.deletedAt, ...SIGNAL_COLUMNS })
        .from(products)
        .leftJoin(sql`(${signalsIn(key.vaultId)}) AS page`, sql`page.record_id = ${products.id}`)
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

  return <Reader extends { readonly vaultId: string }>(
    d1: D1Database,
    asked: Asked<Reader, Agent, Form>,
  ) => ({
    /** `after` より後に変わったもの。`latest` は、保管庫の最後の変更の番号 */
    async page(
      reader: Reader,
      after: number,
      now: number,
    ): Promise<{ products: LiveReminder[]; more: boolean; latest: number } | undefined> {
      const { shape, values: agent } = asked(reader, now);
      const { products: size, recordBytes } = AGENT_PAGE;
      const page = { vaultId: reader.vaultId, after, limit: size + 1, recordBytes };
      const [[vault], rows] = await send(d1, readPage(shape, { agent, page }));
      if (vault?.readable !== 1) return undefined;
      const found = rows
        .slice(0, size)
        .flatMap(({ record, ...row }) => (record === null ? [] : [{ ...row, record }]));
      return { products: found, more: found.length < rows.length, latest: vault.latest };
    },

    /** 合図がなくても、記録があれば返す。ほかは `productReader` と同じ */
    async find(
      reader: Reader,
      id: string,
      now: number,
    ): Promise<(LiveReminder & { readonly deleted: boolean }) | null | undefined> {
      const { shape, values: agent } = asked(reader, now);
      const key = { vaultId: reader.vaultId, id };
      const [[vault], [found]] = await send(d1, readOne(shape, { agent, key }));
      if (vault?.readable !== 1) return undefined;
      if (!found) return null;
      const { deletedAt, ...reminder } = found;
      return { ...reminder, deleted: deletedAt !== null };
    },
  });
}
