import { and, eq, gt, isNull, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type {
  AgentNotice,
  AgentSession,
  AgentSessionStore,
  AgentWriter,
  EditAction,
  PreviousKey,
} from '../application/ports.ts';
import { currentAssetScope, reachesAssets } from './asset-scope.ts';
import { isPaused } from './pause.ts';
import { isAway, learned } from './places.ts';
import { agentTokens } from './schema.ts';

/** identity・vault・household の表を読む条件。それぞれのコンテキストが組み立て、app/ が渡す */
export interface AgentStanding {
  /** 要求が来た国 */
  readonly country: string;
  /** 無効にも、切り離しにもなっていない */
  readonly accountAttached: (accountId: SQL) => SQL;
  /** アプリの運営者か。`find` が要求ごとに 1 度だけ確かめ、上限を選ぶことだけに使う */
  readonly operatorAccount: () => Promise<(accountId: SQL) => SQL>;
  /** トークンの、自分だけの保管庫。エージェントに使わせるかは見ない */
  readonly homeOpenable: (accountId: SQL, vaultId: SQL, keyVersion: SQL) => SQL;
  /** エージェントが、いまその保管庫を使えるか */
  readonly vaultOpenable: (
    vault: {
      readonly tokenId: SQL;
      readonly accountId: SQL;
      readonly vaultId: SQL;
      readonly keyVersion: SQL;
    },
    withPeople?: boolean,
  ) => SQL;
  /** トークンで包んだ鍵。なければ NULL */
  readonly agentWrapOf: (tokenId: SQL, vaultId: SQL, keyVersion: SQL) => SQL<string | null>;
  /** トークンに包みのある、共有の保管庫の `vault_id` と `key_version` を選ぶ問い合わせ */
  readonly sharedVaultsHeldBy: (tokenId: SQL) => SQL;
}

/** 共有の保管庫を選ぶときに、ほかのコンテキストの表から読むもの */
export interface SharedVaultColumns {
  readonly previousKeysOf: (vaultId: SQL) => SQL<string>;
  /** 0 か 1 */
  readonly showsPeople: (vaultId: SQL) => SQL<number>;
  readonly vaultWritable: (accountId: SQL, vaultId: SQL) => SQL;
  /** 名前の暗号文・鍵の版・名前の版の JSON */
  readonly nameOf: (vaultId: SQL) => SQL<string>;
}

/** 1 日 (UTC) に道具を呼べる回数 */
export interface CallLimits {
  /** 1 人。その人のトークンを、止めたものも足して数える */
  readonly perAccount: number;
  /** 持ち主が運営者のときの、1 人の数 */
  readonly perOperator: number;
  /** アプリ全体 */
  readonly all: number;
}

/** 1 人が、1 日 (UTC) に書ける回数 */
export interface WriteLimits {
  /** 足すか直す */
  readonly writes: number;
  /** 運営者が、足すか直す */
  readonly operatorWrites: number;
  /** 運営者も同じ */
  readonly deletes: number;
}
type WriteCount = 'writes' | 'deletes';

const { id, accountId, vaultId, keyVersion } = agentTokens;
const COLUMNS = {
  token: sql`${id}`,
  account: sql`${accountId}`,
  vault: sql`${vaultId}`,
  keyVersion: sql`${keyVersion}`,
} as const;

const wrapOf = ({ agentWrapOf }: AgentStanding) =>
  agentWrapOf(COLUMNS.token, COLUMNS.vault, COLUMNS.keyVersion);

/** トークンの行が、生きているものか。一時停止と国は見ない */
const alive = (standing: AgentStanding, now: number) =>
  and(
    isNull(agentTokens.stoppedAt),
    gt(agentTokens.expiresAt, now),
    standing.accountAttached(COLUMNS.account),
    standing.homeOpenable(COLUMNS.account, COLUMNS.vault, COLUMNS.keyVersion),
    sql`${wrapOf(standing)} IS NOT NULL`,
  );

/**
 * トークンの行が、いま使えるものか。読む文と書く文のすべてに入れる。一時停止したものと、違う国からの
 * 要求では使えない。確かめた後に、持ち主が止めるか国を外しても、読めも書けもしない。
 * 保管庫を使えるかは、`vaultOpen` で確かめる
 */
const usable = (standing: AgentStanding, now: number) =>
  and(alive(standing, now), sql`NOT ${isPaused(now)}`, sql`NOT ${isAway(standing.country)}`);

/** トークンの行から見て、保管庫をいま使えるか。渡さなければ、トークンの自分だけの保管庫 */
const vaultOpen = (
  { vaultOpenable }: AgentStanding,
  vault: { readonly vaultId: SQL; readonly keyVersion: SQL } = {
    vaultId: COLUMNS.vault,
    keyVersion: COLUMNS.keyVersion,
  },
  withPeople = false,
) => vaultOpenable({ tokenId: COLUMNS.token, accountId: COLUMNS.account, ...vault }, withPeople);

const tokenOpen = (standing: AgentStanding, session: AgentSession, now: number) =>
  sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${and(
    eq(id, session.id),
    eq(vaultId, session.home.vaultId),
    usable(standing, now),
  )})`;

/**
 * 製品を読む文に入れる、トークンと、使う保管庫がまだ使えるかの条件。「人」か資産を見せる要求では、いまも
 * 許しているかも確かめる。app/ が library に渡す
 */
export const agentOpen =
  (standing: AgentStanding) =>
  (session: AgentSession, now: number): SQL => {
    const vault = session.isShared
      ? { vaultId: sql`${session.vaultId}`, keyVersion: sql`${session.keyVersion}` }
      : undefined;
    return sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${and(
      eq(id, session.id),
      eq(vaultId, session.home.vaultId),
      usable(standing, now),
      reachesAssets(session.assetScope),
      vaultOpen(standing, vault, session.showsPeople),
    )})`;
  };

/**
 * その日 (UTC) の回数。止めたトークンの分も足す。日付の変わり目に、前の日の要求が後から届いても、
 * 回数を 1 に戻さない。新しいほうの日に数える
 * @param accountId 渡せば、その人の分だけ
 */
const usedToday = (kind: 'calls' | WriteCount, now: number, accountId?: string): SQL =>
  sql`(SELECT coalesce(sum(${sql.raw(`used.${kind}`)}), 0) FROM agent_tokens AS used WHERE used.last_used_day >= ${dayOf(now)}${accountId === undefined ? sql`` : sql` AND used.account_id = ${accountId}`})`;

const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** 要求のはじめに読んだ範囲で、いまも資産を見せてよいか */
const stillReaches = ({ id: tokenId, assetScope }: AgentSession) =>
  sql<number>`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${and(eq(id, tokenId), reachesAssets(assetScope))})`;

/** 使えなかった理由。`alive` は、トークンがまだ使えるか */
const closedBy = (found: { readonly alive: number; readonly reaches: number } | undefined) => {
  if (found?.alive !== 1) return 'unauthenticated';
  return found.reaches === 1 ? 'vault-unavailable' : 'assets-narrowed';
};

type WriteAction = 'add' | EditAction;

const { canAdd, canDelete } = agentTokens;
/** 要る許可と、数える列 */
const WRITES: Record<WriteAction, { readonly needs: SQL; readonly counts: WriteCount }> = {
  add: { needs: sql`${canAdd}`, counts: 'writes' },
  edit: { needs: sql`${canAdd}`, counts: 'writes' },
  empty: { needs: sql`${canAdd} AND ${canDelete}`, counts: 'writes' },
  delete: { needs: sql`${canDelete}`, counts: 'deletes' },
};

/** 共有の保管庫に書くときに、household の表に書く文と条件。app/ が渡す */
export interface SharedWriting {
  /** アプリ全体で、1 日に共有の保管庫へ書ける回数の、残りがあるか。運営者は、ほかの人の分を残して止まる */
  readonly writesLeft: (now: number, isOperator: boolean) => SQL;
  /** 知らせを残し、回数を数える文 */
  readonly note: (
    d1: D1Database,
    event: AgentNotice & {
      readonly vaultId: string;
      readonly accountId: string;
      readonly keyVersion: number;
    },
    now: number,
    when: SQL,
  ) => BatchItem<'sqlite'>[];
}

/**
 * 製品を書く文に入れる条件と、一緒に書く文。すること (`action`) ごとに違う。app/ が library に渡す
 * @param limits その人のトークンを、止めたものも足して数える
 */
export function agentWriting(
  d1: D1Database,
  standing: AgentStanding,
  limits: WriteLimits,
  shared: SharedWriting,
) {
  const db = drizzle(d1);
  return (action: WriteAction) => {
    const { needs, counts } = WRITES[action];
    // 空にしたものは戻せないので、運営者もゆるめない
    const limitOf = (isOperator: boolean) =>
      isOperator && counts === 'writes' && action !== 'empty'
        ? limits.operatorWrites
        : limits[counts];
    return {
      open: agentOpen(standing),
      writable: (session: AgentWriter): SQL =>
        sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${eq(id, session.id)} AND ${needs})`,
      withinLimit: ({ accountId: owner, isShared, isOperator }: AgentWriter, now: number): SQL =>
        sql`(${usedToday(counts, now, owner)} < ${limitOf(isOperator)}${isShared ? sql` AND ${shared.writesLeft(now, isOperator)}` : sql``})`,
      /** 同じ要求で、先に `countCall` が日付をそろえている */
      count: (writer: AgentWriter, now: number, when: SQL) => {
        const { notice, isShared } = writer;
        // 知らせずに共有のものを書くことはない
        if (isShared !== (notice !== undefined)) throw new Error('unexpected notice');
        const { accountId: owner, vaultId: vault, keyVersion: version } = writer;
        const target = { vaultId: vault, accountId: owner, keyVersion: version };
        return [
          db
            .update(agentTokens)
            .set({ [counts]: sql`${agentTokens[counts]} + 1` })
            .where(and(eq(id, writer.id), when)),
          ...(notice ? shared.note(d1, { ...notice, ...target }, now, when) : []),
        ];
      },
    };
  };
}

export function agentSessionStore(
  d1: D1Database,
  standing: AgentStanding,
  columns: SharedVaultColumns,
  limits: CallLimits,
): AgentSessionStore {
  const db = drizzle(d1);
  const held = sql`(${standing.sharedVaultsHeldBy(COLUMNS.token)}) AS chosen`;
  /** FROM の中からは、外の行を見られないので、ID を渡す */
  const heldBy = (session: AgentSession) =>
    sql`(${standing.sharedVaultsHeldBy(sql`${session.id}`)}) AS chosen`;
  const chosen = {
    vaultId: sql<string>`chosen.vault_id`,
    keyVersion: sql<number>`chosen.key_version`,
  };
  const shared = {
    ...chosen,
    keyWrap: standing.agentWrapOf(COLUMNS.token, chosen.vaultId, chosen.keyVersion),
    showsPeople: columns.showsPeople(chosen.vaultId).mapWith(Boolean),
    canWrite: sql`${columns.vaultWritable(COLUMNS.account, chosen.vaultId)}`.mapWith(Boolean),
  };
  /** トークンに包みがあり、いま使える、共有の保管庫の行 */
  const sharedOf = (session: AgentSession, now: number) =>
    and(
      eq(id, session.id),
      eq(vaultId, session.home.vaultId),
      usable(standing, now),
      vaultOpen(standing, chosen),
    );

  return {
    async find(lookup, now) {
      const operatorAccount = await standing.operatorAccount();
      const [token] = await db
        .select({
          id,
          accountId,
          isOperator: operatorAccount(COLUMNS.account).mapWith(Boolean),
          vaultId,
          keyVersion,
          name: agentTokens.name,
          keyWrap: wrapOf(standing),
          canAdd: agentTokens.canAdd,
          canDelete: agentTokens.canDelete,
          assetScope: currentAssetScope,
          isPaused: isPaused(now).mapWith(Boolean),
          isAway: isAway(standing.country).mapWith(Boolean),
          showsPeople: columns.showsPeople(COLUMNS.vault).mapWith(Boolean),
          hasShared: sql`EXISTS (SELECT 1 FROM ${held})`.mapWith(Boolean),
          reachesPeople:
            sql`(${vaultOpen(standing, undefined, true)} OR EXISTS (SELECT 1 FROM ${held} WHERE ${vaultOpen(standing, chosen, true)}))`.mapWith(
              Boolean,
            ),
        })
        .from(agentTokens)
        .where(and(eq(agentTokens.lookup, lookup), alive(standing, now)));
      if (!token) return undefined;
      const { keyWrap, isPaused: paused, isAway: away, ...rest } = token;
      if (keyWrap === null) return undefined;
      if (paused || away) {
        const { id: tokenId, accountId: owner, canAdd, canDelete, hasShared, reachesPeople } = rest;
        const reach = { canAdd, canDelete, hasShared, reachesPeople };
        return { held: paused ? 'paused' : 'away', id: tokenId, accountId: owner, ...reach };
      }
      const home = { vaultId: rest.vaultId, keyVersion: rest.keyVersion, keyWrap };
      return {
        ...{ ...rest, ...home, home, held: null },
        ...{ isShared: false, canWrite: true, previousKeys: [] },
      };
    },

    async noteTried(tokenId, now) {
      const today = dayOf(now);
      await db
        .update(agentTokens)
        .set({ triedDay: today })
        .where(
          and(
            eq(id, tokenId),
            isPaused(now),
            sql`coalesce(${agentTokens.triedDay}, '') < ${today}`,
          ),
        );
    },

    async choose(session, wanted, now) {
      const [vault] = await db
        .select({ ...shared, previousKeys: columns.previousKeysOf(chosen.vaultId) })
        .from(agentTokens)
        .innerJoin(heldBy(session), sql`${chosen.vaultId} = ${wanted}`)
        .where(sharedOf(session, now));
      if (!vault || vault.keyWrap === null) return undefined;
      const { keyWrap, previousKeys, ...rest } = vault;
      return {
        ...session,
        ...rest,
        keyWrap,
        isShared: true,
        previousKeys: JSON.parse(previousKeys) as PreviousKey[],
      };
    },

    async vaults(session, now) {
      const [[home], found] = await db.batch([
        db
          .select({ open: vaultOpen(standing).mapWith(Boolean) })
          .from(agentTokens)
          .where(and(eq(id, session.id), usable(standing, now))),
        db
          .select({ ...shared, name: columns.nameOf(chosen.vaultId) })
          .from(agentTokens)
          .innerJoin(heldBy(session), sql`1`)
          .where(sharedOf(session, now))
          .orderBy(chosen.vaultId),
      ]);
      return {
        home: home?.open === true,
        shared: found.flatMap(({ keyWrap, name, ...vault }) =>
          keyWrap === null
            ? []
            : [{ ...vault, keyWrap, name: JSON.parse(name) as { content: string } & Versions }],
        ),
      };
    },

    async countCall(session, now, needsVault = true) {
      const today = dayOf(now);
      const count = (column: SQL, added: 0 | 1) =>
        sql`CASE WHEN ${agentTokens.lastUsedDay} >= ${today} THEN ${column} + ${added} ELSE ${added} END`;
      const usableToken = tokenOpen(standing, session, now);
      const open = needsVault ? agentOpen(standing)(session, now) : usableToken;
      const [counted, [token]] = await db.batch([
        db
          .update(agentTokens)
          .set({
            lastUsedDay: sql`max(coalesce(${agentTokens.lastUsedDay}, ''), ${today})`,
            calls: count(sql`${agentTokens.calls}`, 1),
            writes: count(sql`${agentTokens.writes}`, 0),
            deletes: count(sql`${agentTokens.deletes}`, 0),
            // 2 つの国から同時に来ても、先に書いた 1 つに決まり、後のものは下の条件で断る
            countries: learned(standing.country),
          })
          .where(
            and(
              eq(id, session.id),
              open,
              sql`${usedToday('calls', now, session.accountId)} < ${session.isOperator ? limits.perOperator : limits.perAccount}`,
              sql`${usedToday('calls', now)} < ${limits.all}`,
            ),
          )
          .returning({ id }),
        db
          .select({
            ...{ alive: sql<number>`${usableToken}`, open: sql<number>`${open}` },
            reaches: stillReaches(session),
          })
          .from(sql`(SELECT 1)`),
      ]);
      if (counted.length === 1) return 'counted';
      return token?.open === 1 ? 'daily-limit' : closedBy(token);
    },

    async whyClosed(session, now) {
      const [token] = await db
        .select({
          alive: sql<number>`${tokenOpen(standing, session, now)}`,
          reaches: stillReaches(session),
        })
        .from(sql`(SELECT 1)`);
      return closedBy(token);
    },
  };
}

interface Versions {
  readonly keyVersion: number;
  readonly version: number;
}
