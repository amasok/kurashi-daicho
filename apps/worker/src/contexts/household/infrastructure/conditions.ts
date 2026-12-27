import {
  canInHousehold,
  type HouseholdAction,
  type HouseholdRole,
  type OwnedAction,
} from '@torisetsu/domain/household';
import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { OpenSession } from '../../identity/index.ts';
import type { KeyPair, Outcome, Proven, Refusal } from '../application/ports.ts';
import { householdCounts } from './schema.ts';

/** 本人が置く包みの種類。`account` は `/api/household` だけで使う */
export type PersonalWrap = 'account' | 'shared';

/** 使う API ごとの違い */
export interface HouseholdSettings {
  /** アプリ全体で、1 日に数える、共有の保管庫の操作の重さ (docs/cost.md) */
  readonly weightPerDay: number;
  /** 1 人が入れる数 */
  readonly maxJoined: number;
  readonly ownWrap: PersonalWrap;
}

/**
 * identity・vault・library の表を読み書きする文と、その条件。それぞれのコンテキストが組み立て、app/ が渡す。
 * どれも書く文に入れて、確かめた後の割り込みも断る。
 */
export interface HouseholdAccess {
  readonly sessionOpen: (session: OpenSession, now: number) => SQL;
  readonly sessionWritable: (session: OpenSession, now: number) => SQL;
  /** 無効にも、切り離しにもなっていない */
  readonly accountAttached: (accountId: SQL) => SQL;
  readonly authKeyMatches: (proven: Pick<Proven, 'session' | 'authKeyHash'>) => SQL;
  /** 鍵の組がまだないか、同じ公開鍵のもの */
  readonly keyPairUsable: (accountId: string, publicKey: string) => SQL;
  /** 鍵の組がまだなければ置く文 */
  readonly addKeyPair: (
    d1: D1Database,
    keyPair: KeyPair & { readonly accountId: string; readonly createdAt: number },
    when: SQL,
  ) => BatchItem<'sqlite'>;
  readonly vaultExists: (vaultId: string) => SQL;
  /** 保管庫のいまの鍵の版。なければ NULL */
  readonly keyVersionOf: (vaultId: SQL) => SQL<number>;
  /** いまの版の鍵の、その人の包み。なければ NULL */
  readonly keyWrapOf: (
    kind: PersonalWrap | 'member',
    accountId: SQL,
    vaultId: SQL,
  ) => SQL<string | null>;
  readonly addHouseholdVault: (
    d1: D1Database,
    vault: {
      readonly id: string;
      readonly keyWrap: string;
      readonly ownerId: string;
      readonly createdAt: number;
      readonly kind: PersonalWrap;
    },
    when: SQL,
  ) => BatchItem<'sqlite'>[];
  readonly addMemberWrap: (
    d1: D1Database,
    wrap: {
      readonly accountId: SQL;
      readonly vaultId: SQL;
      readonly keyVersion: number;
      readonly keyWrap: string;
      readonly createdAt: number;
    },
    when: SQL,
  ) => BatchItem<'sqlite'>;
  /** 本人の鍵の包みを置く文。もうあれば、置き直す */
  readonly putPersonalWrap: (
    d1: D1Database,
    wrap: {
      readonly kind: PersonalWrap;
      readonly accountId: string;
      readonly vaultId: SQL;
      readonly keyVersion: number;
      readonly keyWrap: string;
      readonly createdAt: number;
    },
    when: SQL,
  ) => BatchItem<'sqlite'>;
  readonly removeMemberWrap: (
    d1: D1Database,
    wrap: { readonly accountId: string; readonly vaultId: SQL; readonly keyVersion: number },
    when: SQL,
  ) => BatchItem<'sqlite'>;
  /** 保管庫の中で、最後に付けた変更の番号 */
  readonly latestChange: (vaultId: SQL) => SQL<number>;
  /** 保管庫の記録の数 */
  readonly productsIn: (vaultId: SQL) => SQL<number>;
}

/** 1 回に返す知らせの数。新しいものから */
export const MAX_EVENTS = 200;

/** 表を読まずに、式の値だけを選ぶとき */
export const ONE_ROW = sql`(SELECT 1)`;

/** その人がいま入っている保管庫の数 */
export const joinedBy = (accountId: string | SQL) =>
  sql<number>`(SELECT count(*) FROM household_members AS joined WHERE joined.account_id = ${accountId} AND joined.ended_at IS NULL)`;

/** その人がオーナーの保管庫の数 */
export const ownedBy = (accountId: string | SQL) =>
  sql<number>`(SELECT count(*) FROM household_members AS owned JOIN households AS held ON held.vault_id = owned.vault_id AND held.manager_id = owned.account_id WHERE owned.account_id = ${accountId} AND owned.ended_at IS NULL)`;

/** ほかのコンテキストの文に入れる、その共有の保管庫にいま入っている人かの条件。app/ が渡す */
export const memberOf = (accountId: string | SQL, vaultId: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM household_members AS member WHERE member.vault_id = ${vaultId} AND member.account_id = ${accountId} AND member.ended_at IS NULL)`;

/** ほかのコンテキストの文に入れる、その人がいま入っている共有の保管庫の ID を選ぶ問い合わせ */
export const vaultsJoinedBy = (accountId: string | SQL): SQL =>
  sql`SELECT joined.vault_id FROM household_members AS joined WHERE joined.account_id = ${accountId} AND joined.ended_at IS NULL`;

/** ほかのコンテキストの文に入れる、その共有の保管庫にいま入っている人の ID を選ぶ問い合わせ */
export const membersOf = (vaultId: SQL): SQL =>
  sql`SELECT member.account_id FROM household_members AS member WHERE member.vault_id = ${vaultId} AND member.ended_at IS NULL`;

/**
 * その共有の保管庫で、その操作ができるか。入っていなければ NULL。
 * できることの表は domain の 1 つだけにする
 */
export function permitted(
  accountId: string | SQL,
  vaultId: SQL,
  action: Exclude<HouseholdAction, OwnedAction>,
): SQL {
  const can = (role: HouseholdRole) => sql.raw(canInHousehold(role, action) ? '1' : '0');
  return sql`(SELECT CASE WHEN mine.manager_id = me.account_id THEN ${can('manager')} WHEN me.role = 'edit' THEN ${can('edit')} ELSE ${can('view')} END FROM household_members AS me JOIN households AS mine ON mine.vault_id = me.vault_id WHERE me.vault_id = ${vaultId} AND me.account_id = ${accountId} AND me.ended_at IS NULL)`;
}

/** ほかのコンテキストの文に入れる、その共有の保管庫に書ける人かの条件。app/ が渡す */
export const editorOf = (accountId: string | SQL, vaultId: SQL): SQL =>
  sql`coalesce(${permitted(accountId, vaultId, 'change')}, 0)`;

type Check<Name extends string> = readonly (readonly [Name, SQL])[];

/** 上から順に見て、はじめに成り立たなかったものの名前。すべて成り立てば NULL */
export const firstUnmet = <Name extends string>(checks: Check<Name>) =>
  sql<Name | null>`CASE ${sql.join(
    // 名前はコードの中の決まった文字だけ。D1 が 1 つの文に渡せる値は 100 個までなので、値にしない
    checks.map(
      ([name, condition]) => sql`WHEN (${condition}) IS NOT TRUE THEN ${sql.raw(`'${name}'`)}`,
    ),
    sql` `,
  )} END`;

/** 使えるアカウントの、開いたセッション */
export function standing(
  access: HouseholdAccess,
  session: OpenSession,
  now: number,
): Check<Refusal> {
  return [
    ['unauthenticated', access.sessionOpen(session, now)],
    [
      'read-only',
      sql`${access.sessionWritable(session, now)} AND ${access.accountAttached(sql`${session.accountId}`)}`,
    ],
  ];
}

/** それに加えて、その場で示した authKey が合う */
export function proof(access: HouseholdAccess, proven: Proven): Check<Refusal> {
  return [
    ...standing(access, proven.session, proven.now),
    ['proof-rejected', access.authKeyMatches(proven)],
  ];
}

/**
 * 操作の重さ (docs/stage-5.md の「費用」)。1 につき 10 行まで。
 * 認めるには、その人が抜けるか外れるときに書く分も入れてある
 */
export const WEIGHTS = { create: 2, invite: 1, request: 1, approve: 6 } as const;

/** UTC の日付 */
export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

export const withinLimit = (weight: number, perDay: number, now: number): SQL =>
  sql`coalesce((SELECT counted.weight FROM household_counts AS counted WHERE counted.day = ${dayOf(now)}), 0) + ${weight} <= ${perDay}`;

/**
 * 許すかどうかを確かめ、許すときだけ重さを数える文。`batch` のはじめに置き、続く文の条件に
 * `counted` を入れる。続く文が条件の元を書き替えても、何度も確かめ直さずに済む。
 * @param outcome 許すなら NULL になる式
 */
export function countOperation(d1: D1Database, weight: number, now: number, outcome: SQL) {
  const db = drizzle(d1);
  const [day, operationId] = [dayOf(now), crypto.randomUUID()];
  return {
    decide: db.select({ outcome: sql<string | null>`${outcome}` }).from(ONE_ROW),
    count: db
      .insert(householdCounts)
      .select(sql`SELECT ${day}, ${weight}, ${operationId} WHERE ${outcome} IS NULL`)
      .onConflictDoUpdate({
        target: householdCounts.day,
        set: {
          weight: sql`${householdCounts.weight} + excluded.weight`,
          operationId: sql`excluded.operation_id`,
        },
      }),
    counted: sql`EXISTS (SELECT 1 FROM household_counts AS counted WHERE counted.day = ${day} AND counted.operation_id = ${operationId})`,
  };
}

/** 書けたら `outcome` は NULL */
export function toOutcome(decided: { readonly outcome: string | null } | undefined): Outcome {
  if (!decided) throw new Error('household operation was not decided');
  return (decided.outcome ?? 'done') as Outcome;
}

/** その保管庫にいる人か、前にいた人の、控えか名札の版。なければ 0 */
export const versionBefore = (
  column: 'notes_version' | 'name_version',
  vaultId: SQL,
  accountId: SQL,
) =>
  sql<number>`coalesce((SELECT ${sql.raw(`before.${column}`)} FROM household_members AS before WHERE before.vault_id = ${vaultId} AND before.account_id = ${accountId}), 0)`;
