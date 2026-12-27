// 確かめてから書くまでの間に、ほかの操作を割り込ませる
import { dump, type Server } from './client.ts';

/** `matching` の文を含む、次の batch の直前に 1 度だけ割り込む。返る関数は、割り込んだ直後の DB の中身 */
export function beforeBatch(server: Server, matching: RegExp, action: () => Promise<unknown>) {
  const { DB } = server.env;
  const marked = new WeakSet<object>();
  let after: string | undefined;
  server.env.DB = {
    prepare: (query: string) => {
      const statement = DB.prepare(query);
      if (!matching.test(query)) return statement;
      return {
        bind: (...values: unknown[]) => {
          const bound = statement.bind(...values);
          marked.add(bound);
          return bound;
        },
      };
    },
    batch: async (statements: D1PreparedStatement[]) => {
      if (after === undefined && statements.some((statement) => marked.has(statement))) {
        await action();
        after = await dump();
      }
      return DB.batch(statements);
    },
  } as unknown as D1Database;
  return () => {
    server.env.DB = DB;
    if (after === undefined) throw new Error('not interrupted');
    return after;
  };
}
