// D1 に送る文と値を、流さずに書きとめる
import { env } from 'cloudflare:workers';

/** 文と、渡した値。まとめて流したときは、はじめに `batch` と文の数を置く */
export type Sent = readonly [sql: string, values: readonly unknown[]];

/**
 * 文を流さずに書きとめる D1
 * @param answer 文ごとに返す行。省けば、どの文にも 0 行
 */
export function recordingD1(answer: (sent: Sent) => object[] = () => []) {
  const sent: Sent[] = [];
  const statement = (sql: string, values: readonly unknown[]): D1PreparedStatement => {
    const run = () => {
      sent.push([sql, values]);
      return Promise.resolve({ results: answer([sql, values]) });
    };
    return {
      ...{ run, all: run },
      bind: (...next: unknown[]) => statement(sql, next),
      raw: async () => (await run()).results.map((row) => Object.values(row) as unknown[]),
    } as unknown as D1PreparedStatement;
  };
  const DB = {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: D1PreparedStatement[]) => {
      sent.push(['batch', [statements.length]]);
      return Promise.all(statements.map((one) => one.all()));
    },
  } as unknown as D1Database;
  return {
    DB,
    /** 書きとめたものを取り出して、空にする */
    take: (): Sent[] => sent.splice(0),
  };
}

/** 回数の上限が名前ごとに違う環境。取り違えると値に出る。設定の上限を変えても、値は変わらない */
export function recordingEnv(DB: D1Database, allowlist = 'one@example.com,two@example.com'): Env {
  const key = (letter: string) => btoa(letter.repeat(32));
  const limitOf = (name: string) =>
    String(
      Array.from(name).reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 499, 7) + 1,
    );
  const limits = Object.keys(env)
    .filter((name) => /_LIMIT(?:_BYTES)?$/.test(name))
    .map((name) => [name, limitOf(name)] as const);
  return {
    ...env,
    ...Object.fromEntries(limits),
    ...{ LIBRARY_GENERATION: '1', TODO_ENABLED: 'true', EMAIL_RECIPIENT_ALLOWLIST: allowlist },
    ...{ EMAIL_LOOKUP_KEY: key('a'), EMAIL_CODE_KEY: key('b') },
    ...{ EMAIL_ENCRYPTION_KEYS: `1:${key('c')}`, DB },
  };
}
