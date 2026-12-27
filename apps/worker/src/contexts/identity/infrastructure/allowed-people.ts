import { countingPeriods, type EmailAddress } from '@torisetsu/domain/identity';
import { and, eq, isNull, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { AddressHolder, AllowedBy, AllowedPeople } from '../application/ports.ts';
import type { OpenSession } from '../application/session.ts';
import {
  kept,
  OPEN_SESSION_TABLES,
  openSession,
  reachable,
  writable,
} from './account-conditions.ts';
import { anyFull, countSend, increase } from './email-sends.ts';
import { proven } from './key-change.ts';
import { accounts, allowedPeople as people } from './schema.ts';

/** 足す・外すを合わせて数える、`email_sends` の名前。アドレスの HMAC とは重ならない */
const CHANGES = 'allowed-people';

/**
 * 秘密の値の許可リストと、運営者が画面から足した人の表を、合わせて 1 つに見せる。
 * 要求ごとに作り、秘密の値の HMAC は 1 度だけ計算する。
 */
export function allowedPeople(
  d1: D1Database,
  commandedEmails: readonly EmailAddress[],
  lookupHmac: (email: EmailAddress) => Promise<string>,
  { limit, changesPerDay }: { limit: number; changesPerDay: number },
): AllowedPeople {
  const db = drizzle(d1);
  let computed: Promise<{ email: EmailAddress; emailHmac: string }[]> | undefined;
  const commanded = () =>
    (computed ??= Promise.all(
      [...new Set(commandedEmails)].map(async (email) => ({
        email,
        emailHmac: await lookupHmac(email),
      })),
    ));
  /** 秘密の値の HMAC を、行の `value` にした表 */
  const commandedRows = async () =>
    sql`json_each(${JSON.stringify((await commanded()).map(({ emailHmac }) => emailHmac))})`;
  const counterAt = (now: number) => ({
    scope: CHANGES,
    period: countingPeriods(now).day,
    limit: changesPerDay,
  });
  const operatorSession = async (session: OpenSession, now: number) =>
    sql`EXISTS (SELECT 1 FROM ${OPEN_SESSION_TABLES} WHERE ${and(openSession(session, now), operating(await commandedRows()))})`;

  return {
    async find(emailHmac) {
      // 秘密の値にあっても表を読む。読む回数の違いから、許可の有無を知らせない
      const [[added], secret] = await Promise.all([
        db.select({ id: people.id }).from(people).where(eq(people.emailHmac, emailHmac)),
        commanded(),
      ]);
      if (secret.some((person) => person.emailHmac === emailHmac)) return 'command';
      return added && 'screen';
    },

    async isOperator(session, now) {
      const [found] = await db.all<{ operating: number }>(
        sql`SELECT ${await operatorSession(session, now)} AS operating`,
      );
      return found?.operating === 1;
    },

    async list(now) {
      const [added, holders] = await db.batch([
        db.select().from(people).orderBy(people.addedAt, people.id),
        db
          .select()
          .from(accounts)
          .where(kept(now))
          .orderBy(sql`${accounts.detachedAt} DESC NULLS FIRST`, accounts.id),
      ]);
      return {
        commanded: await commanded(),
        added: added.map((person) => ({ ...encryptedOf(person), id: person.id })),
        holders: holders.map((account) => ({
          ...encryptedOf(account),
          accountId: account.id,
          state: stateOf(account),
        })),
        limit,
      };
    },

    async add({ id, emailHmac, ciphertext, keyVersion }, proof) {
      const { now } = proof;
      const counter = counterAt(now);
      const secret = await commandedRows();
      const allowed = and(proven(proof), operating(secret));
      const listed = sql`(EXISTS (SELECT 1 FROM ${people} WHERE ${eq(people.emailHmac, emailHmac)}) OR ${emailHmac} IN (SELECT value FROM ${secret}))`;
      // 秘密の値・表・使えるアカウントの、重なりを除いたアドレス。無効にした人は、書き込まないので数えない
      const counted = sql`(SELECT value AS hmac FROM ${secret} UNION SELECT ${people.emailHmac} FROM ${people} UNION SELECT ${accounts.emailHmac} FROM ${accounts} WHERE ${reachable(now)})`;
      // もう数えているアドレスを許しても、人は増えない
      const roomy = sql`((SELECT count(*) FROM ${counted}) < ${limit} OR ${emailHmac} IN ${counted})`;
      const [[decided], added] = await db.batch([
        db
          .select({
            allowed: sql<number>`EXISTS (SELECT 1 FROM ${OPEN_SESSION_TABLES} WHERE ${allowed})`.as(
              'allowed',
            ),
            listed: sql<number>`${listed}`.as('listed'),
            roomy: sql<number>`${roomy}`.as('roomy'),
          })
          .from(sql`(SELECT 1)`),
        db
          .insert(people)
          .select(
            sql`SELECT ${id}, ${emailHmac}, ${ciphertext}, ${keyVersion}, ${now} FROM ${OPEN_SESSION_TABLES} WHERE ${and(allowed, sql`NOT ${listed}`, roomy, sql`NOT ${anyFull([counter])}`)}`,
          )
          .returning({ id: people.id }),
        increase(db, [counter], sql`EXISTS (SELECT 1 FROM ${people} WHERE ${eq(people.id, id)})`),
      ]);
      if (added.length === 1) return 'added';
      if (decided?.allowed !== 1) return 'refused';
      if (decided.listed === 1) return 'listed';
      return decided.roomy === 1 ? 'daily-limit' : 'crowded';
    },

    async remove(id, session, now) {
      const counter = counterAt(now);
      const operator = await operatorSession(session, now);
      const inUse = sql`EXISTS (SELECT 1 FROM ${people} JOIN ${accounts} ON ${accounts.emailHmac} = ${people.emailHmac} WHERE ${and(eq(people.id, id), reachable(now))})`;
      const exists = sql`EXISTS (SELECT 1 FROM ${people} WHERE ${eq(people.id, id)})`;
      const removable = and(operator, exists, sql`NOT ${inUse}`);
      if (await countSend(db, [counter], [counter], removable)) {
        // 数えた後に登録されていたら、消さない。登録のほうも、この行があることを確かめて書く
        const removed = await db
          .delete(people)
          .where(and(eq(people.id, id), removable))
          .returning({ id: people.id });
        if (removed.length === 1) return 'removed';
      }
      const [decided] = await db.all<{ operating: number; existing: number; used: number }>(
        sql`SELECT ${operator} AS operating, ${exists} AS existing, ${inUse} AS used`,
      );
      if (decided?.operating !== 1) return 'refused';
      if (decided.existing !== 1) return 'removed';
      return decided.used === 1 ? 'in-use' : 'daily-limit';
    },
  };
}

/**
 * 登録とアドレスの変更を書く文に入れる条件。確かめた後に、運営者が外していたら書かせない。
 * 秘密の値は、要求の間に変わらない
 */
export function stillAllowed(emailHmac: string, by: AllowedBy): SQL {
  return by === 'command'
    ? sql`1`
    : sql`EXISTS (SELECT 1 FROM allowed_people AS allowed WHERE allowed.email_hmac = ${emailHmac})`;
}

/**
 * `OPEN_SESSION_TABLES` の行が、運営者のものか。作り直しで切り離したアカウントは、同じアドレスでも除く
 * @param commanded 秘密の値の HMAC を、行の `value` にした表
 */
const operating = (commanded: SQL) =>
  and(
    writable(),
    isNull(accounts.detachedAt),
    sql`${accounts.emailHmac} IN (SELECT value FROM ${commanded})`,
  );

const encryptedOf = (row: {
  emailHmac: string;
  emailCiphertext: string;
  emailKeyVersion: number;
}) => ({
  emailHmac: row.emailHmac,
  ciphertext: row.emailCiphertext,
  keyVersion: row.emailKeyVersion,
});

function stateOf({ disabledAt, detachedAt }: typeof accounts.$inferSelect): AddressHolder['state'] {
  if (disabledAt !== null) return 'stopped';
  return detachedAt === null ? 'using' : 'leaving';
}
