import { type AgentAssetScope, isCountry } from '@torisetsu/domain/agent';
import { FIRST_VAULT_KEY_VERSION } from '@torisetsu/domain/vault';
import { and, eq, gt, isNull, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import { inPlace, reusable, send, type Shape, type Slots } from '../../../shared/statements.ts';
import type {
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

/** 運営者を見分けるための値。identity が作り、app/ が渡す */
interface OperatorValues {
  /** アドレスの HMAC の JSON */
  readonly commandedHmacs: string;
  readonly restored: string;
}

/** identity・vault・household の表を読む条件。それぞれのコンテキストが組み立て、app/ が渡す */
export interface AgentStanding {
  /** 無効にも、切り離しにもなっていない */
  readonly accountAttached: (accountId: SQL) => SQL;
  /** アプリの運営者か。`find` が要求ごとに 1 度だけ確かめ、上限を選ぶことだけに使う */
  readonly operatorAccount: (accountId: SQL, operators: Slots<OperatorValues>) => SQL;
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
  readonly previousKeysOf: (vaultId: SQL, firstVersion: SQL) => SQL<string>;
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
const alive = (standing: AgentStanding, now: SQL) =>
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
const usable = (
  standing: AgentStanding,
  { now, country }: OpenSlots,
  { knowsCountry }: OpenShape,
) =>
  and(alive(standing, now), sql`NOT ${isPaused(now)}`, sql`NOT ${isAway(country, knowsCountry)}`);

/** トークンの行から見て、保管庫をいま使えるか。渡さなければ、トークンの自分だけの保管庫 */
const vaultOpen = (
  { vaultOpenable }: AgentStanding,
  vault: { readonly vaultId: SQL; readonly keyVersion: SQL } = {
    vaultId: COLUMNS.vault,
    keyVersion: COLUMNS.keyVersion,
  },
  withPeople = false,
) =>
  vaultOpenable(
    {
      ...{ tokenId: COLUMNS.token, accountId: COLUMNS.account },
      ...{ vaultId: vault.vaultId, keyVersion: vault.keyVersion },
    },
    withPeople,
  );

/** 条件に渡す値。`agent_tokens` の行と、使う保管庫と、要求が来たとき */
export type OpenValues = ReturnType<ReturnType<typeof askedOpen>>['values'];
type OpenSlots = Slots<OpenValues>;

/** 条件の形を決めるもの */
export interface OpenShape extends Shape {
  readonly assetScope: AgentAssetScope;
  readonly showsPeople: boolean;
  readonly isShared: boolean;
  /** 国として分かる所からの要求か */
  readonly knowsCountry: boolean;
}

/** @param country 要求が来た国 */
export const askedOpen =
  (country: string) =>
  (
    session: Pick<
      AgentSession,
      'id' | 'home' | 'vaultId' | 'keyVersion' | 'assetScope' | 'showsPeople' | 'isShared'
    >,
    now: number,
  ) => {
    const { id: tokenId, home, vaultId: used, keyVersion: version } = session;
    const { assetScope, showsPeople, isShared } = session;
    const shape: OpenShape = {
      ...{ assetScope, showsPeople, isShared, knowsCountry: isCountry(country) },
    };
    const vaults = { homeVaultId: home.vaultId, vaultId: used, keyVersion: version };
    return { shape, values: { tokenId, ...vaults, country, now } };
  };

const tokenOpen = (standing: AgentStanding, at: OpenSlots, shape: OpenShape) =>
  sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${and(
    eq(id, at.tokenId),
    eq(vaultId, at.homeVaultId),
    usable(standing, at, shape),
  )})`;

/**
 * 製品を読む文に入れる、トークンと、使う保管庫がまだ使えるかの条件。「人」か資産を見せる要求では、いまも
 * 許しているかも確かめる。app/ が library に渡す
 */
export const agentOpen =
  (standing: AgentStanding) =>
  (at: OpenSlots, shape: OpenShape): SQL =>
    sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${and(
      eq(id, at.tokenId),
      eq(vaultId, at.homeVaultId),
      usable(standing, at, shape),
      reachesAssets(shape.assetScope),
      vaultOpen(standing, shape.isShared ? at : undefined, shape.showsPeople),
    )})`;

/**
 * その日 (UTC) の回数。止めたトークンの分も足す。日付の変わり目に、前の日の要求が後から届いても、
 * 回数を 1 に戻さない。新しいほうの日に数える
 * @param accountId 渡せば、その人の分だけ
 */
const usedToday = (kind: 'calls' | WriteCount, today: SQL, accountId?: SQL): SQL =>
  sql`(SELECT coalesce(sum(${sql.raw(`used.${kind}`)}), 0) FROM agent_tokens AS used WHERE used.last_used_day >= ${today}${accountId === undefined ? sql`` : sql` AND used.account_id = ${accountId}`})`;

const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** 要求のはじめに読んだ範囲で、いまも資産を見せてよいか */
const stillReaches = ({ tokenId }: OpenSlots, { assetScope }: OpenShape) =>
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

type WritingValues = ReturnType<ReturnType<ReturnType<typeof askedWriting>>>['values'];
type WritingShape = OpenShape & { readonly action: WriteAction };

/** 共有の保管庫に書くときに、household の表に書く文と条件。app/ が渡す */
export interface SharedWriting {
  /** アプリ全体で、1 日に共有の保管庫へ書ける回数の、残りがあるか */
  readonly writesLeft: (perDay: SQL, today: SQL) => SQL;
  /** 知らせを残し、回数を数える文 */
  readonly note: (
    db: DrizzleD1Database,
    event: Slots<WritingValues>,
    when: SQL,
  ) => BatchItem<'sqlite'>[];
}

/** 書く許可があるか */
const permits = (tokenId: SQL, action: WriteAction): SQL =>
  sql`EXISTS (SELECT 1 FROM ${agentTokens} WHERE ${eq(id, tokenId)} AND ${WRITES[action].needs})`;

/**
 * 製品を書く文に入れる条件と、一緒に書く文。すること (`action`) ごとに違う。app/ が library に渡す
 * @param vault 保管庫を開けるか、書けるかの条件
 */
export const agentWriting =
  <Vault extends object>(standing: AgentStanding, vault: Vault, shared: SharedWriting) =>
  (db: DrizzleD1Database, at: Slots<WritingValues>, shape: WritingShape) => {
    const { counts } = WRITES[shape.action];
    const sharedLeft = shape.isShared
      ? sql` AND ${shared.writesLeft(at.sharedPerDay, at.today)}`
      : sql``;
    return {
      ...vault,
      open: agentOpen(standing)(at, shape),
      writable: permits(at.tokenId, shape.action),
      withinLimit: sql`(${usedToday(counts, at.today, at.accountId)} < ${at.perDay}${sharedLeft})`,
      /** 同じ要求で、先に `countCall` が日付をそろえている */
      count: (when: SQL) => [
        db
          .update(agentTokens)
          .set({ [counts]: sql`${agentTokens[counts]} + 1` })
          .where(and(eq(id, at.tokenId), when)),
        ...(shape.isShared ? shared.note(db, at, when) : []),
      ],
    };
  };

/**
 * 書く要求の、文の形と値
 * @param limits その人のトークンを、止めたものも足して数える
 * @param sharedPerDay アプリ全体で、1 日に共有の保管庫へ書ける回数。運営者は、ほかの人の分を残して止まる
 */
export const askedWriting =
  (
    country: string,
    limits: WriteLimits,
    sharedPerDay: { readonly all: number; readonly forOperator: number },
  ) =>
  (action: WriteAction) =>
  (writer: AgentWriter, now: number) => {
    const { notice, isShared, isOperator } = writer;
    // 知らせずに共有のものを書くことはない
    if (isShared !== (notice !== undefined)) throw new Error('unexpected notice');
    const { shape, values } = askedOpen(country)(writer, now);
    const { counts } = WRITES[action];
    return {
      shape: { ...shape, action },
      values: {
        ...values,
        ...{ accountId: writer.accountId, today: dayOf(now) },
        // 空にしたものは戻せないので、運営者もゆるめない
        perDay:
          isOperator && counts === 'writes' && action !== 'empty'
            ? limits.operatorWrites
            : limits[counts],
        sharedPerDay: isOperator ? sharedPerDay.forOperator : sharedPerDay.all,
        noticeId: notice?.id ?? null,
        noticeKind: notice?.kind ?? null,
        noticeContent: notice?.content ?? null,
      },
    };
  };

/** 「追加」の許可があるか */
export const mayAdd = ({ id: tokenId }: Pick<AgentSession, 'id'>): SQL =>
  permits(sql`${tokenId}`, 'add');

/** 要求ごとに変わるもの */
interface SessionRequest {
  readonly d1: D1Database;
  /** 要求が来た国 */
  readonly country: string;
  readonly operators: () => Promise<OperatorValues>;
  readonly limits: CallLimits;
}

/** 文を使い回すので、読み込んだときに 1 度だけ呼び、要求ごとのものは後から渡す */
export function agentSessionStore(standing: AgentStanding, columns: SharedVaultColumns) {
  const held = sql`(${standing.sharedVaultsHeldBy(COLUMNS.token)}) AS chosen`;
  /** FROM の中からは、外の行を見られないので、ID を渡す */
  const heldBy = ({ tokenId }: OpenSlots) =>
    sql`(${standing.sharedVaultsHeldBy(tokenId)}) AS chosen`;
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
  const sharedOf = (at: OpenSlots, shape: OpenShape) =>
    and(
      eq(id, at.tokenId),
      eq(vaultId, at.homeVaultId),
      usable(standing, at, shape),
      vaultOpen(standing, chosen),
    );

  const findToken = reusable<
    { login: { lookup: string; now: number; country: string }; operators: OperatorValues },
    { knowsCountry: boolean }
  >()((db, { login, operators }, { knowsCountry }) => [
    db
      .select({
        id,
        accountId,
        isOperator: standing.operatorAccount(COLUMNS.account, operators).mapWith(Boolean),
        vaultId,
        keyVersion,
        name: agentTokens.name,
        keyWrap: wrapOf(standing),
        canAdd: agentTokens.canAdd,
        canDelete: agentTokens.canDelete,
        assetScope: currentAssetScope,
        isPaused: isPaused(login.now).mapWith(Boolean),
        isAway: isAway(login.country, knowsCountry).mapWith(Boolean),
        showsPeople: columns.showsPeople(COLUMNS.vault).mapWith(Boolean),
        hasShared: sql`EXISTS (SELECT 1 FROM ${held})`.mapWith(Boolean),
        reachesPeople:
          sql`(${vaultOpen(standing, undefined, true)} OR EXISTS (SELECT 1 FROM ${held} WHERE ${vaultOpen(standing, chosen, true)}))`.mapWith(
            Boolean,
          ),
      })
      .from(agentTokens)
      .where(and(eq(agentTokens.lookup, login.lookup), alive(standing, login.now))),
  ]);

  const chooseVault = reusable<
    { open: OpenValues; asked: { wanted: string; firstVersion: number } },
    OpenShape
  >()((db, { open, asked }, shape) => [
    db
      .select({
        ...shared,
        previousKeys: columns.previousKeysOf(chosen.vaultId, asked.firstVersion),
      })
      .from(agentTokens)
      .innerJoin(heldBy(open), sql`${chosen.vaultId} = ${asked.wanted}`)
      .where(sharedOf(open, shape)),
  ]);

  const count = reusable<
    {
      open: OpenValues;
      call: {
        accountId: string;
        today: string;
        one: number;
        zero: number;
        perDay: number;
        perDayInAll: number;
        /** 覚える国 */
        learned: string | null;
      };
    },
    { open: OpenShape; needsVault: boolean }
  >()((db, { open: at, call }, { open: shape, needsVault }) => {
    const counted = (column: SQL, added: SQL) =>
      sql`CASE WHEN ${agentTokens.lastUsedDay} >= ${call.today} THEN ${column} + ${added} ELSE ${added} END`;
    const usableToken = tokenOpen(standing, at, shape);
    const open = needsVault ? agentOpen(standing)(at, shape) : usableToken;
    return [
      db
        .update(agentTokens)
        .set({
          lastUsedDay: sql`max(coalesce(${agentTokens.lastUsedDay}, ''), ${call.today})`,
          calls: counted(sql`${agentTokens.calls}`, call.one),
          writes: counted(sql`${agentTokens.writes}`, call.zero),
          deletes: counted(sql`${agentTokens.deletes}`, call.zero),
          // 2 つの国から同時に来ても、先に書いた 1 つに決まり、後のものは下の条件で断る
          countries: learned(call.learned),
        })
        .where(
          and(
            eq(id, at.tokenId),
            open,
            sql`${usedToday('calls', call.today, call.accountId)} < ${call.perDay}`,
            sql`${usedToday('calls', call.today)} < ${call.perDayInAll}`,
          ),
        )
        .returning({ id }),
      db
        .select({
          ...{ alive: sql<number>`${usableToken}`, open: sql<number>`${open}` },
          reaches: stillReaches(at, shape),
        })
        .from(sql`(SELECT 1)`),
    ];
  });

  return ({ d1, country, operators, limits }: SessionRequest): AgentSessionStore => {
    const db = drizzle(d1);
    const asked = askedOpen(country);

    return {
      async find(lookup, now) {
        const login = { lookup, now, country };
        const [[token]] = await send(
          d1,
          findToken({ knowsCountry: isCountry(country) }, { login, operators: await operators() }),
        );
        if (!token) return undefined;
        const { keyWrap, isPaused: paused, isAway: away, ...rest } = token;
        if (keyWrap === null) return undefined;
        if (paused || away) {
          const {
            id: tokenId,
            accountId: owner,
            canAdd,
            canDelete,
            hasShared,
            reachesPeople,
          } = rest;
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
        const { shape, values: open } = asked(session, now);
        const [[vault]] = await send(
          d1,
          chooseVault(shape, { open, asked: { wanted, firstVersion: FIRST_VAULT_KEY_VERSION } }),
        );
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
        const { shape, values } = asked(session, now);
        const at = inPlace(values);
        const [[home], found] = await db.batch([
          db
            .select({ open: vaultOpen(standing).mapWith(Boolean) })
            .from(agentTokens)
            .where(and(eq(id, at.tokenId), usable(standing, at, shape))),
          db
            .select({ ...shared, name: columns.nameOf(chosen.vaultId) })
            .from(agentTokens)
            .innerJoin(heldBy(at), sql`1`)
            .where(sharedOf(at, shape))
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
        const { shape, values: open } = asked(session, now);
        const call = {
          ...{ accountId: session.accountId, today: dayOf(now), one: 1, zero: 0 },
          perDay: session.isOperator ? limits.perOperator : limits.perAccount,
          perDayInAll: limits.all,
          learned: isCountry(country) ? country : null,
        };
        const [counted, [token]] = await send(
          d1,
          count({ open: shape, needsVault }, { open, call }),
        );
        if (counted.length === 1) return 'counted';
        return token?.open === 1 ? 'daily-limit' : closedBy(token);
      },

      async whyClosed(session, now) {
        const { shape, values } = asked(session, now);
        const at = inPlace(values);
        const [token] = await db
          .select({
            alive: sql<number>`${tokenOpen(standing, at, shape)}`,
            reaches: stillReaches(at, shape),
          })
          .from(sql`(SELECT 1)`);
        return closedBy(token);
      },
    };
  };
}

interface Versions {
  readonly keyVersion: number;
  readonly version: number;
}
