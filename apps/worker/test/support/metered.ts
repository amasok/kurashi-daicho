// D1 に書いた行の数を数える

/** 書いた行の数 (無料の枠で数えるもの) を足していく D1 */
export function meteredD1(database: D1Database): { DB: D1Database; written: () => number } {
  let written = 0;
  const counted = <T extends D1Result>(result: T): T => {
    written += result.meta.rows_written;
    return result;
  };
  const originals = new WeakMap<object, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const all = async () => counted(await statement.all());
    const wrapped = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      all,
      run: async () => counted(await statement.run()),
      // raw() は書いた数を返さないので、all() から作る
      raw: async () => (await all()).results.map((row) => Object.values(row)),
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, statement);
    return wrapped;
  };
  const DB = {
    prepare: (query: string) => wrap(database.prepare(query)),
    batch: async (statements: D1PreparedStatement[]) =>
      (
        await database.batch(statements.map((statement) => originals.get(statement) ?? statement))
      ).map(counted),
  } as unknown as D1Database;
  return { DB, written: () => written };
}
