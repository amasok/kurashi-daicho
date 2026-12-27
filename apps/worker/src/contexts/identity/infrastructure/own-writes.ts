import { countingPeriods, OWN_WRITES_PER_DAY, PENDING_WRITES } from '@torisetsu/domain/identity';
import { type SQL, sql } from 'drizzle-orm';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import type { OwnWrites } from '../application/ports.ts';
import { anyFull, countSend, increase } from './email-sends.ts';
import { emailSends } from './schema.ts';

// 数は email_sends に置く。アドレスの HMAC や、ほかの数の名前とは重ならない

/** アプリ全体でも合わせて数えるもの。この名前で始まる行を足す */
const KEY_CHANGES = 'key-change:';
/** `KEY_CHANGES` で始まる名前の、すぐ後 */
const AFTER_KEY_CHANGES = 'key-change;';

/** @param keyChangesPerDay アプリ全体で、1 日 (UTC) にパスキーを足し始めるか復旧キーを作り直せる数 */
export function ownWrites(d1: D1Database, keyChangesPerDay: number): OwnWrites {
  const db = drizzle(d1);
  return {
    reservePending({ id, accountId, verifiedBy, expiresAt }, write, now) {
      const counter = {
        ...(verifiedBy === 'email-code'
          ? { scope: `pending:${id}`, period: { name: 'session', endsAt: expiresAt } }
          : { scope: `pending:${accountId}`, period: countingPeriods(now).day }),
        amount: PENDING_WRITES[write],
        limit: PENDING_WRITES.limit,
      };
      return countSend(db, [counter], [counter]);
    },

    reservePasskeyLogin(accountId, now) {
      const counter = {
        scope: `passkey-login:${accountId}`,
        period: countingPeriods(now).day,
        limit: OWN_WRITES_PER_DAY['passkey-login'],
      };
      return countSend(db, [counter], [counter]);
    },

    async reservePasskeyChallenge({ accountId }, now) {
      const { full, count } = keyChangeCount(
        db,
        { kind: 'passkey-challenge', accountId, now },
        keyChangesPerDay,
      );
      return (await count(sql`NOT ${full}`)).length === 1;
    },
  };
}

export interface DailyCount {
  /** もう受け付けないかの条件 */
  readonly full: SQL;
  readonly count: (when: SQL) => ReturnType<typeof increase>;
}

interface Counted<Kind> {
  readonly kind: Kind;
  readonly accountId: string;
  readonly now: number;
}

/**
 * 鍵を変える回数。1 つのアカウントとアプリ全体の、両方の上限で断る。書くのは 1 行だけで、
 * アプリ全体の数は、その日のアカウントの行を足す
 */
export function keyChangeCount(
  db: DrizzleD1Database,
  { kind, accountId, now }: Counted<'passkey-challenge' | 'recovery-key'>,
  perDay: number,
): DailyCount {
  const { day } = countingPeriods(now);
  const counter = {
    scope: `${KEY_CHANGES}${kind}:${accountId}`,
    period: day,
    limit: OWN_WRITES_PER_DAY[kind],
  };
  const total = sql`(SELECT coalesce(sum(${emailSends.sent}), 0) FROM ${emailSends} WHERE ${emailSends.scope} >= ${KEY_CHANGES} AND ${emailSends.scope} < ${AFTER_KEY_CHANGES} AND ${emailSends.period} = ${day.name})`;
  return {
    full: sql`(${anyFull([counter])} OR ${total} >= ${perDay})`,
    count: (when) => increase(db, [counter], when),
  };
}

/** ほかをすべてログアウトする回数。取られた端末を止める操作なので、ほかの人の回数では断らない */
export function endOthersCount(
  db: DrizzleD1Database,
  { accountId, now }: Omit<Counted<never>, 'kind'>,
): DailyCount {
  const counter = {
    scope: `end-others:${accountId}`,
    period: countingPeriods(now).day,
    limit: OWN_WRITES_PER_DAY['end-others'],
  };
  return { full: anyFull([counter]), count: (when) => increase(db, [counter], when) };
}
