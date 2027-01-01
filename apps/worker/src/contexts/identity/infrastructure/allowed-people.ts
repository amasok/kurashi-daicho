import { countingPeriods, type EmailAddress, WAITLIST } from '@torisetsu/domain/identity';
import { and, eq, gt, isNull, lte, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { Slots } from '../../../shared/statements.ts';
import type {
  AddressHolder,
  AllowedBy,
  AllowedPeople,
  Notice,
  WaitingPerson,
} from '../application/ports.ts';
import type { OpenSession } from '../application/session.ts';
import {
  kept,
  OPEN_SESSION_TABLES,
  openSession,
  reachable,
  RESTORED,
  writable,
} from './account-conditions.ts';
import { anyFull, countSend, increase } from './email-sends.ts';
import { proven } from './key-change.ts';
import { accounts, allowedPeople as people, notices, waitlist } from './schema.ts';

/** 足す・外すを合わせて数える、`email_sends` の名前。アドレスの HMAC とは重ならない */
const CHANGES = 'allowed-people';
const APPROVED = 'waitlist-approved';

type LookupHmac = (email: EmailAddress) => Promise<string>;

/** 秘密の値の許可リスト。HMAC は、はじめて使うときに 1 度だけ計算する */
function commandedPeople(emails: readonly EmailAddress[], lookupHmac: LookupHmac) {
  let computed: Promise<{ email: EmailAddress; emailHmac: string }[]> | undefined;
  const commanded = () =>
    (computed ??= Promise.all(
      [...new Set(emails)].map(async (email) => ({ email, emailHmac: await lookupHmac(email) })),
    ));
  const commandedHmacs = async () =>
    JSON.stringify((await commanded()).map(({ emailHmac }) => emailHmac));
  return { commanded, commandedHmacs, commandedRows: async () => rowsOf(await commandedHmacs()) };
}

/** 秘密の値の HMAC を、行の `value` にした表 */
const rowsOf = (hmacs: string | SQL): SQL => sql`json_each(${hmacs})`;

/**
 * ほかのコンテキストの文に入れる、アカウントが運営者のものかの条件。無効にしたかは見ない。
 * 画面の「使える人」と同じく、いまのアドレスで決める
 * @param operators `operatorValuesOf` の値
 */
export const operatorAccount = (accountId: SQL, operators: Slots<OperatorValues>): SQL =>
  sql`EXISTS (SELECT 1 FROM ${accounts} WHERE ${and(sql`${accounts.id} = ${accountId}`, operating(rowsOf(operators.commandedHmacs), operators.restored))})`;

type OperatorValues = Awaited<ReturnType<typeof operatorValuesOf>>;

/** `operatorAccount` に渡す値。秘密の値の許可リストの HMAC と、変えられないアカウントの印 */
export const operatorValuesOf = async (
  commandedEmails: readonly EmailAddress[],
  lookupHmac: LookupHmac,
) => ({
  commandedHmacs: await commandedPeople(commandedEmails, lookupHmac).commandedHmacs(),
  restored: RESTORED,
});

/**
 * 秘密の値の許可リストと、運営者が画面から足した人の表を、合わせて 1 つに見せる。
 * 要求ごとに作り、秘密の値の HMAC は 1 度だけ計算する。
 */
export function allowedPeople(
  d1: D1Database,
  commandedEmails: readonly EmailAddress[],
  lookupHmac: LookupHmac,
  {
    limit,
    changesPerDay,
    waitingRows,
  }: { limit: number; changesPerDay: number; waitingRows: number },
): AllowedPeople {
  const db = drizzle(d1);
  const { commanded, commandedRows } = commandedPeople(commandedEmails, lookupHmac);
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

    async findOperator() {
      const [found] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(operating(await commandedRows()), isNull(accounts.disabledAt)))
        .orderBy(accounts.createdAt, accounts.id)
        .limit(1);
      return found?.id;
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

    async add({ id, emailHmac, ciphertext, keyVersion }, proof, from) {
      const { now } = proof;
      const counter = counterAt(now);
      const secret = await commandedRows();
      const allowed = and(proven(proof), operating(secret));
      const listed = sql`(EXISTS (SELECT 1 FROM ${people} WHERE ${eq(people.emailHmac, emailHmac)}) OR ${emailHmac} IN (SELECT value FROM ${secret}))`;
      // 秘密の値・表・使えるアカウントの、重なりを除いたアドレス。無効にした人は、書き込まないので数えない
      const counted = sql`(SELECT value AS hmac FROM ${secret} UNION SELECT ${people.emailHmac} FROM ${people} UNION SELECT ${accounts.emailHmac} FROM ${accounts} WHERE ${reachable(now)})`;
      // もう数えているアドレスを許しても、人は増えない
      const roomy = sql`((SELECT count(*) FROM ${counted}) < ${limit} OR ${emailHmac} IN ${counted})`;
      const waiting = from
        ? sql`EXISTS (SELECT 1 FROM ${waitlist} WHERE ${and(eq(waitlist.id, from.waitingId), eq(waitlist.emailHmac, emailHmac))})`
        : sql`1`;
      const written = sql`EXISTS (SELECT 1 FROM ${people} WHERE ${eq(people.id, id)})`;
      const [[decided], added] = await db.batch([
        db
          .select({
            allowed: sql<number>`EXISTS (SELECT 1 FROM ${OPEN_SESSION_TABLES} WHERE ${allowed})`.as(
              'allowed',
            ),
            listed: sql<number>`${listed}`.as('listed'),
            roomy: sql<number>`${roomy}`.as('roomy'),
            waiting: sql<number>`${waiting}`.as('waiting'),
          })
          .from(sql`(SELECT 1)`),
        db
          .insert(people)
          .select(
            sql`SELECT ${id}, ${emailHmac}, ${ciphertext}, ${keyVersion}, ${now} FROM ${OPEN_SESSION_TABLES} WHERE ${and(allowed, sql`NOT ${listed}`, roomy, waiting, sql`NOT ${anyFull([counter])}`)}`,
          )
          .returning({ id: people.id }),
        increase(db, [counter], written),
        ...(from ? [recordApproval(from.notice, written)] : []),
        db.delete(waitlist).where(and(eq(waitlist.emailHmac, emailHmac), written)),
      ]);
      if (added.length === 1) return 'added';
      if (decided?.allowed !== 1) return 'refused';
      if (decided.listed === 1) return 'listed';
      if (decided.waiting !== 1) return 'not-waiting';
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
        const [removed] = await db.batch([
          db
            .delete(people)
            .where(and(eq(people.id, id), removable))
            .returning({ id: people.id }),
          // 足し直したときに、前の知らせまで送り直さない
          db
            .delete(notices)
            .where(and(eq(notices.id, id), eq(notices.kind, APPROVED), sql`NOT ${exists}`)),
        ]);
        if (removed.length === 1) return 'removed';
      }
      const [decided] = await db.all<{ operating: number; existing: number; used: number }>(
        sql`SELECT ${operator} AS operating, ${exists} AS existing, ${inUse} AS used`,
      );
      if (decided?.operating !== 1) return 'refused';
      if (decided.existing !== 1) return 'removed';
      return decided.used === 1 ? 'in-use' : 'daily-limit';
    },

    async waiting(now, limit) {
      // 許した後に申し込んだ人の行も残っている。min() と一緒に選ぶ列は、いちばん古い行のものになる
      const [found, unsent, [stored]] = await db.batch([
        db
          .select({
            ...{ id: waitlist.id, emailHmac: waitlist.emailHmac },
            ...{ ciphertext: waitlist.emailCiphertext, keyVersion: waitlist.emailKeyVersion },
            requestedAt: sql<number>`min(${waitlist.requestedAt})`.as('first_requested_at'),
            count: sql<number>`count(*) OVER ()`.as('people_count'),
          })
          .from(waitlist)
          .where(and(gt(waitlist.expiresAt, now), sql`NOT ${await waitedInVain()}`))
          .groupBy(waitlist.emailHmac)
          .orderBy(sql`first_requested_at`, waitlist.id)
          .limit(limit),
        db
          .select({ id: people.id })
          .from(people)
          .innerJoin(notices, and(eq(notices.id, people.id), eq(notices.kind, APPROVED))),
        db.select({ rows: sql<number>`count(*)`.as('stored_rows') }).from(waitlist),
      ]);
      return {
        count: found[0]?.count ?? 0,
        people: found.map(({ id, emailHmac, ciphertext, keyVersion, requestedAt }) => ({
          ...{ id, emailHmac, ciphertext, keyVersion, requestedAt },
        })),
        unsent: unsent.map(({ id }) => id),
        full: (stored?.rows ?? 0) >= waitingRows,
      };
    },

    async countWaiting(now) {
      const [found] = await db
        .select({ count: sql<number>`count(DISTINCT ${waitlist.emailHmac})`.as('people_count') })
        .from(waitlist)
        .where(and(gt(waitlist.expiresAt, now), sql`NOT ${await waitedInVain()}`));
      return found?.count ?? 0;
    },

    async tidyWaiting(now) {
      const repeated = sql`EXISTS (SELECT 1 FROM waitlist AS earlier WHERE earlier.email_hmac = ${waitlist.emailHmac} AND (earlier.requested_at, earlier.id) < (${waitlist.requestedAt}, ${waitlist.id}))`;
      await db
        .delete(waitlist)
        .where(
          and(
            lte(waitlist.requestedAt, now - WAITLIST.tidyAfter),
            sql`(${await waitedInVain()} OR ${repeated})`,
          ),
        );
    },

    async findWaiting(id, now): Promise<WaitingPerson | undefined> {
      const [found] = await db
        .select()
        .from(waitlist)
        .where(and(eq(waitlist.id, id), gt(waitlist.expiresAt, now)));
      return found && { ...encryptedOf(found), id: found.id, requestedAt: found.requestedAt };
    },

    async dismiss(id, session, now) {
      const operator = await operatorSession(session, now);
      await db
        .delete(waitlist)
        .where(
          and(
            sql`${waitlist.emailHmac} IN (SELECT chosen.email_hmac FROM waitlist AS chosen WHERE chosen.id = ${id})`,
            operator,
          ),
        );
    },
  };

  /** 申し込みの行が、もう許している人のものか */
  async function waitedInVain(): Promise<SQL> {
    return sql`(${waitlist.emailHmac} IN (SELECT ${people.emailHmac} FROM ${people} UNION SELECT value FROM ${await commandedRows()}))`;
  }

  /** 足した人への知らせ。ID は足した人と同じにし、まだ送れていないことを一覧に出せるようにする */
  function recordApproval({ id, accountId, kind, createdAt, expiresAt, email }: Notice, when: SQL) {
    return db
      .insert(notices)
      .select(
        sql`SELECT ${id}, ${accountId}, ${kind}, ${createdAt}, ${expiresAt}, ${email?.ciphertext ?? null}, ${email?.keyVersion ?? null} WHERE ${when}`,
      );
  }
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
 * `accounts` の行が、運営者のものか。作り直しで切り離したアカウントは、同じアドレスでも除く
 * @param commanded 秘密の値の HMAC を、行の `value` にした表
 */
const operating = (commanded: SQL, restored?: SQL) =>
  and(
    writable(restored),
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
