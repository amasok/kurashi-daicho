// R2 を呼ぶのは、このファイルだけにする。R2 は無料の枠を超えると、そのまま請求される (docs/cost.md)。
// binding をほかから使うと lint が断る。どの操作も、D1 で回数を増やせたときの行 (許可) がないと呼べない。
import { type SQL, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { CHUNK_TIMEOUT } from '../application/limits.ts';
import { dayOf } from './conditions.ts';
import { r2Operations } from './schema.ts';

/** 1 日 (UTC) に R2 を呼べる回数 */
export interface R2Limits {
  /** Class A (書き込み系) */
  readonly writesPerDay: number;
  /** Class B (読み取り系) */
  readonly readsPerDay: number;
}

type Use = 'put' | 'get' | 'delete' | 'list';

/** 1 回の削除と、1 回の一覧で扱う数。R2 の決まりでもある */
export const MAX_KEYS = 1_000;
/** 1 日に消す回数 */
export const DELETIONS_PER_DAY = 3;

/**
 * 料金の種類。まとめて消す操作は料金の表に名前がないので、書き込みに数える。
 * 片付けと見回りの分は取っておき、断片を置くことだけで使い切らせない。使い切ると、容量が空かなくなる
 */
const COSTS = {
  put: { kind: 'write', reserved: DELETIONS_PER_DAY + 1 },
  delete: { kind: 'write', reserved: 0 },
  list: { kind: 'write', reserved: 0 },
  get: { kind: 'read', reserved: 0 },
} as const;

declare const GRANTED: unique symbol;

/** `countOperation` の文が D1 で書けたときにだけ返る行。1 回だけ使える */
export interface Permit<Operation extends Use> {
  /** 触ってよい名前。`delete` と `list` では空 */
  readonly key: string & { readonly [GRANTED]: Operation };
  /** 置く大きさ */
  readonly bytes: number;
}

/** 今日の回数が、まだ上限より少ない */
export function underDailyLimit(use: Use, limits: R2Limits, now: number): SQL {
  const { kind, reserved } = COSTS[use];
  const limit = (kind === 'write' ? limits.writesPerDay : limits.readsPerDay) - reserved;
  return sql`coalesce((SELECT operations FROM r2_operations WHERE day = ${dayOf(now)} AND kind = ${kind}), 0) < ${limit}`;
}

/**
 * R2 を呼ぶ前に、今日の回数を 1 つ増やす文。上限に達しているか `when` が成り立たなければ、
 * 何も書かず、行も返さない
 */
export function countOperation<Operation extends Use>(
  db: DrizzleD1Database,
  use: Operation,
  { limits, now, when }: { limits: R2Limits; now: number; when: SQL },
  { key, bytes }: { key: SQL; bytes: SQL } = { key: sql`''`, bytes: sql`0` },
) {
  return db
    .insert(r2Operations)
    .select(
      sql`SELECT ${dayOf(now)}, ${COSTS[use].kind}, 1 WHERE ${when} AND ${underDailyLimit(use, limits, now)}`,
    )
    .onConflictDoUpdate({
      target: [r2Operations.day, r2Operations.kind],
      set: { operations: sql`${r2Operations.operations} + 1` },
    })
    .returning({
      // 名前を付けないと、式が列の名前になり、batch の結果で順番が入れ替わることがある
      key: sql<Permit<Operation>['key']>`${key}`.as('permit_key'),
      bytes: sql<number>`${bytes}`.as('permit_bytes'),
    });
}

export interface FoundObject {
  readonly key: string;
  readonly size: number;
}

export interface FileBucket {
  /** ちょうど `permit.bytes` バイトを受け取れたときだけ true。例外のときは、置けたか分からない */
  put(permit: Permit<'put'>, body: ReadableStream): Promise<boolean>;
  get(permit: Permit<'get'>): Promise<{ body: ReadableStream; bytes: number } | undefined>;
  /** ない名前が混ざっていてもよい */
  delete(permit: Permit<'delete'>, keys: string[]): Promise<void>;
  /** `after` より後の名前を、名前の順に 1,000 件まで */
  list(permit: Permit<'list'>, after: string): Promise<{ objects: FoundObject[]; more: boolean }>;
}

export function fileBucket({ FILES }: Pick<Env, 'FILES'>): FileBucket {
  const used = new WeakSet<object>();
  const spend = (permit: Permit<Use>) => {
    if (used.has(permit)) throw new Error('permit already used');
    used.add(permit);
  };

  return {
    async put(permit, body) {
      spend(permit);
      const stop = new AbortController();
      const tooLate = Promise.withResolvers<never>();
      const timer = setTimeout(() => {
        // 本文が止まっていると、流れは合図だけでは終わらないことがあるので、待つのもやめる
        stop.abort();
        tooLate.reject(new Error('chunk timed out'));
      }, CHUNK_TIMEOUT);
      // 中身は JavaScript で触らずに流す。多くても少なくても、この流れが失敗にする
      const { readable, writable } = new FixedLengthStream(permit.bytes);
      try {
        const [stored] = await Promise.race([
          Promise.all([
            // 無料の枠があるのは Standard だけ
            FILES.put(permit.key, readable, { storageClass: 'Standard' }),
            body.pipeTo(writable, { signal: stop.signal }),
          ]),
          tooLate.promise,
        ]);
        return stored.size === permit.bytes;
      } finally {
        clearTimeout(timer);
        stop.abort();
      }
    },

    async get(permit) {
      spend(permit);
      const object = await FILES.get(permit.key);
      return object ? { body: object.body, bytes: object.size } : undefined;
    },

    async delete(permit, keys) {
      spend(permit);
      if (keys.length > MAX_KEYS) throw new Error('too many keys');
      await FILES.delete(keys);
    },

    async list(permit, after) {
      spend(permit);
      const { objects, truncated } = await FILES.list({
        limit: MAX_KEYS,
        ...(after === '' ? {} : { startAfter: after }),
      });
      return { objects, more: truncated };
    },
  };
}
