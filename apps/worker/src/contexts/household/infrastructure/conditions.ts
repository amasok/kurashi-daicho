import type { AgentVaultSetting } from '@torisetsu/domain/agent';
import {
  canInHousehold,
  canWithProduct,
  type HouseholdAction,
  type HouseholdRole,
  type OwnedAction,
} from '@torisetsu/domain/household';
import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { Notice, OpenSession } from '../../identity/index.ts';
import type { KeyPair, Outcome, Proven, Refusal } from '../application/ports.ts';
import { householdCounts, householdMembers } from './schema.ts';

export interface HouseholdSettings {
  /** アプリ全体で、1 日に数える、共有の保管庫の操作の重さ (docs/cost.md) */
  readonly weightPerDay: number;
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
  /** `accountId` の人への知らせを書く文。1 行も選ばなければ、書かない */
  readonly addNotice: (
    d1: D1Database,
    notice: Omit<Notice, 'accountId'>,
    accountId: SQL,
    when: SQL,
  ) => BatchItem<'sqlite'>;
  /** まだ送れていない知らせを消す文。`ids` は、ID を選ぶ問い合わせ */
  readonly removeNotices: (d1: D1Database, ids: SQL) => BatchItem<'sqlite'>;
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
    kind: 'shared' | 'member',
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
  /** 本人が包み直した鍵を置く文。もうあれば、置き直す */
  readonly putSharedWrap: (
    d1: D1Database,
    wrap: {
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
  /** 前の版の鍵の並びの JSON */
  readonly previousKeysOf: (vaultId: SQL) => SQL<string>;
  /** 保管庫の、エージェントの設定 (0 か 1) */
  readonly agentSettingOf: (setting: AgentVaultSetting, vaultId: SQL) => SQL<number>;
  /** アカウントを切り離した理由。切り離していなければ NULL */
  readonly detachedByOf: (accountId: SQL) => SQL<'reset' | 'restore' | 'withdrawal' | null>;
}

/** 人が出るときに、ほかのコンテキストの表に書く文。household の文と 1 つの batch で流す */
export interface DepartureAccess {
  readonly rotateKey: (
    d1: D1Database,
    rotation: {
      readonly vaultId: SQL;
      readonly ownerId: string;
      readonly keyVersion: number;
      readonly nextKeyVersion: number;
      readonly keyWrap: string;
      readonly previousKey: string;
      readonly members: string;
      readonly createdAt: number;
    },
    when: SQL,
  ) => {
    readonly begin: BatchItem<'sqlite'>;
    readonly begun: SQL;
    readonly finish: readonly BatchItem<'sqlite'>[];
  };
  readonly removeHouseholdWraps: (
    d1: D1Database,
    holders: { accountIds: SQL; tokenIds: SQL; vaultId?: SQL },
    when: SQL,
  ) => BatchItem<'sqlite'>;
  readonly tokensOf: (accountIds: SQL) => SQL;
  /** 入れた人を替えて数え直す。`moves` の列は `vault_id`・`from_id`・`to_id` */
  readonly moveOwnership: (d1: D1Database, moves: SQL) => BatchItem<'sqlite'>[];
  readonly releaseRecords: (d1: D1Database, vaultIds: SQL) => BatchItem<'sqlite'>;
  readonly deleteHouseholdVaults: (d1: D1Database, vaultIds: SQL) => BatchItem<'sqlite'>;
  readonly hasLiveProducts: (vaultId: SQL) => SQL;
}

/** 1 回に返す知らせの数。新しいものから */
export const MAX_EVENTS = 200;

/** 表を読まずに、式の値だけを選ぶとき */
export const ONE_ROW = sql`(SELECT 1)`;

/** その保管庫の `households` の行 (`host`) が、条件に合うか */
export const hostIs = (vaultId: SQL, condition: SQL) =>
  sql`EXISTS (SELECT 1 FROM households AS host WHERE host.vault_id = ${vaultId} AND ${condition})`;

/** その人がいま入っている保管庫の数 */
export const joinedBy = (accountId: string | SQL) =>
  sql<number>`(SELECT count(*) FROM household_members AS joined WHERE joined.account_id = ${accountId} AND joined.ended_at IS NULL)`;

/** その人がオーナーの保管庫の数 */
export const ownedBy = (accountId: string | SQL) =>
  sql<number>`(SELECT count(*) FROM household_members AS owned JOIN households AS held ON held.vault_id = owned.vault_id AND held.manager_id = owned.account_id WHERE owned.account_id = ${accountId} AND owned.ended_at IS NULL)`;

/** その共有の保管庫に、いま入っている人か。確かめ直しを待っていて、まだ開けない人も入る */
export const joinedTo = (accountId: string | SQL, vaultId: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM household_members AS member WHERE member.vault_id = ${vaultId} AND member.account_id = ${accountId} AND member.ended_at IS NULL)`;

/** D1 を前の時点に戻した後は、オーナーが確かめ直すまで、ほかの人には開かせない (docs/release.md) */
const opened = (member: 'member' | 'joined') =>
  sql.raw(
    `${member}.ended_at IS NULL AND (host.check_due = 0 OR host.manager_id = ${member}.account_id)`,
  );

/** ほかのコンテキストの文に入れる、その共有の保管庫をいま開ける人かの条件。app/ が渡す */
export const memberOf = (accountId: string | SQL, vaultId: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM household_members AS member JOIN households AS host ON host.vault_id = member.vault_id WHERE member.vault_id = ${vaultId} AND member.account_id = ${accountId} AND ${opened('member')})`;

/** ほかのコンテキストの文に入れる、その人がいま開ける共有の保管庫の ID を選ぶ問い合わせ */
export const vaultsJoinedBy = (accountId: string | SQL): SQL =>
  sql`SELECT joined.vault_id FROM household_members AS joined JOIN households AS host ON host.vault_id = joined.vault_id WHERE joined.account_id = ${accountId} AND ${opened('joined')}`;

/** ほかのコンテキストの文に入れる、その共有の保管庫をいま開ける人の ID を選ぶ問い合わせ */
export const membersOf = (vaultId: SQL): SQL =>
  sql`SELECT member.account_id FROM household_members AS member JOIN households AS host ON host.vault_id = member.vault_id WHERE member.vault_id = ${vaultId} AND ${opened('member')}`;

/**
 * その共有の保管庫で、その操作ができるか。入っていなければ NULL。
 * 確かめ直しを待つ間は、オーナーのほかの人には、抜けることだけを許す。
 * できることの表は domain の 1 つだけにする
 */
export function permitted(
  accountId: string | SQL,
  vaultId: SQL,
  action: Exclude<HouseholdAction, OwnedAction>,
): SQL {
  const can = (role: HouseholdRole) => sql.raw(canInHousehold(role, action) ? '1' : '0');
  const waiting = action === 'leave' ? sql`` : sql` WHEN mine.check_due = 1 THEN 0`;
  return sql`(SELECT CASE WHEN mine.manager_id = me.account_id THEN ${can('manager')}${waiting} WHEN me.role = 'edit' THEN ${can('edit')} ELSE ${can('view')} END FROM household_members AS me JOIN households AS mine ON mine.vault_id = me.vault_id WHERE me.vault_id = ${vaultId} AND me.account_id = ${accountId} AND me.ended_at IS NULL)`;
}

/** ほかのコンテキストの文に入れる、その共有の保管庫に書ける人かの条件。app/ が渡す */
export const editorOf = (accountId: string | SQL, vaultId: SQL): SQL =>
  sql`coalesce(${permitted(accountId, vaultId, 'change')}, 0)`;

/** 入れた人によって変わる操作ができるか。確かめ直しを待つ間は、オーナーのほかの人には許さない */
const permittedWith = (
  action: OwnedAction,
  accountId: string | SQL,
  vaultId: SQL,
  isOwn: SQL,
  ownerless = sql``,
): SQL => {
  const can = (role: HouseholdRole) =>
    canWithProduct(role, action, false)
      ? sql`1`
      : canWithProduct(role, action, true)
        ? sql`(${isOwn})`
        : sql`0`;
  return sql`coalesce((SELECT CASE WHEN mine.manager_id = me.account_id THEN ${can('manager')} WHEN mine.check_due = 1 THEN 0${ownerless} WHEN me.role = 'edit' THEN ${can('edit')} ELSE ${can('view')} END FROM household_members AS me JOIN households AS mine ON mine.vault_id = me.vault_id WHERE me.vault_id = ${vaultId} AND me.account_id = ${accountId} AND me.ended_at IS NULL), 0)`;
};

/**
 * ほかのコンテキストの文に入れる、その共有の保管庫のものを、すぐに完全に消せる人かの条件。app/ が渡す
 * @param isOwn その人が入れたものか
 */
export const eraserOf = (accountId: string | SQL, vaultId: SQL, isOwn: SQL): SQL =>
  permittedWith('erase', accountId, vaultId, isOwn);

/** 同じく、外へ移せる人かの条件。オーナーがいなければ、編集できる人なら、だれが入れたものでも移せる */
export const moverOf = (accountId: string | SQL, vaultId: SQL, isOwn: SQL): SQL =>
  permittedWith(
    'move',
    accountId,
    vaultId,
    isOwn,
    sql` WHEN mine.manager_id IS NULL AND me.role = 'edit' THEN 1`,
  );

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
 * 認めることと名前で招くことには、その人が抜けるか外れるときに書く分も入れてある。
 * `change` は、権限・名前・エージェントの設定を変えること
 * `handOver` は譲る頼みを出すことで、引き受けて替え、伝言を消すまでの分も入れてある
 * `takeOver` は引き継ぎを申し出ることで、替えて、前のオーナーを外し、伝言を消すまでの分も入れてある
 */
export const WEIGHTS = {
  create: 2,
  invite: 1,
  inviteDirectly: 8,
  request: 1,
  approve: 6,
  change: 1,
  handOver: 4,
  chooseSuccessor: 1,
  takeOver: 10,
} as const;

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
      .select(sql`SELECT ${day}, ${weight}, ${operationId}, 0 WHERE ${outcome} IS NULL`)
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

/** 次に書く版の下限 */
const floorOf = (vaultId: SQL) =>
  sql<number>`coalesce((SELECT host.version_floor FROM households AS host WHERE host.vault_id = ${vaultId}), 0)`;

/** 次に書く版は、これに 1 を足したもの */
export const latestOf = (version: SQL, vaultId: SQL) =>
  sql<number>`max(coalesce(${version}, 0), ${floorOf(vaultId)})`;

/**
 * その保管庫にいる人か、前にいた人の、控えか名札の版。なければ 0。版の下限のほうが大きければ、下限。
 * 次に書く版は、これに 1 を足したもの
 */
export const versionBefore = (
  column: 'notes_version' | 'name_version',
  vaultId: SQL,
  accountId: SQL,
) =>
  latestOf(
    sql`(SELECT ${sql.raw(`before.${column}`)} FROM household_members AS before WHERE before.vault_id = ${vaultId} AND before.account_id = ${accountId})`,
    vaultId,
  );

/** 保管庫にいる人の数。オーナーも入れる */
export const headsIn = (vaultId: SQL) =>
  sql<number>`(SELECT count(*) FROM household_members AS counted WHERE counted.vault_id = ${vaultId} AND counted.ended_at IS NULL)`;

/**
 * 保管庫にいる人と、名前で招いて、まだ受けていない人の数
 * @param except 数えない宛先。これから入れる人
 */
export const takenSeats = (
  access: HouseholdAccess,
  vaultId: SQL,
  now: number,
  except: string | SQL = sql`NULL`,
) =>
  sql<number>`(${headsIn(vaultId)} + (SELECT count(*) FROM household_direct_invites AS seat WHERE seat.vault_id = ${vaultId} AND ${isCurrentInvite(access, sql`seat`, now)} AND seat.account_id IS NOT ${except}))`;

/** 名前の招待が切れていず、鍵の版とオーナーの代が、招いたときのまま。1 つ前のコードは、鍵を入れ替えても招待を消さない */
export const isCurrentInvite = (access: HouseholdAccess, invite: SQL, now: number): SQL =>
  sql`${invite}.expires_at > ${now} AND ${invite}.key_version = ${access.keyVersionOf(sql`${invite}.vault_id`)} AND ${invite}.term = (SELECT home.term FROM households AS home WHERE home.vault_id = ${invite}.vault_id)`;

/** 人の確かめ直しを待っていない。待つ間は、戻った版の鍵を、新しい人に渡さない */
export const checked = (vaultId: SQL) =>
  sql`EXISTS (SELECT 1 FROM households AS host WHERE host.vault_id = ${vaultId} AND host.check_due = 0)`;

/** 前にいた人が戻るときは、終わった行を書き替える */
export const REJOINED = {
  target: [householdMembers.vaultId, householdMembers.accountId],
  set: {
    name: sql`excluded.name`,
    nameKeyVersion: sql`excluded.name_key_version`,
    nameVersion: sql`excluded.name_version`,
    notes: sql`excluded.notes`,
    notesVersion: sql`excluded.notes_version`,
    notesTerm: sql`excluded.notes_term`,
    joinedAt: sql`excluded.joined_at`,
    endedAt: null,
    endedBy: null,
    role: sql`excluded.role`,
    // 前にいたときに許していても、オーナーが決め直すまで「不可」に戻す
    agentAllowed: sql`excluded.agent_allowed`,
  },
};
