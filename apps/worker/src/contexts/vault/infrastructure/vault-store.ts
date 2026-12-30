import { FIRST_VAULT_KEY_VERSION } from '@torisetsu/domain/vault';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { AgentKeyWrap, NewVault, VaultStore } from '../application/ports.ts';
import { vaultKeyWraps, vaults } from './schema.ts';

/** 人が持つ、共有の保管庫の鍵の包み。`member` はオーナーから届いたまま、`shared` は本人が包み直したもの */
type SharedWrap = 'shared' | 'member';

/** 共有の保管庫の、いまの版の鍵の包み */
interface HouseholdKeyWrap {
  /** 開ける人 */
  readonly accountId: string | SQL;
  readonly vaultId: SQL;
  readonly keyVersion: number;
  readonly keyWrap: string;
  readonly createdAt: number;
}

export function vaultStore(d1: D1Database): VaultStore {
  const db = drizzle(d1);
  return {
    listKeyWraps: (accountId) =>
      db
        .select({
          id: vaults.id,
          kind: sql<'personal'>`${vaults.kind}`,
          keyVersion: vaults.keyVersion,
          keyWrap: vaultKeyWraps.wrap,
        })
        .from(vaultKeyWraps)
        .innerJoin(
          vaults,
          and(
            eq(vaults.id, vaultKeyWraps.vaultId),
            eq(vaults.keyVersion, vaultKeyWraps.keyVersion),
          ),
        )
        .where(
          and(
            eq(vaultKeyWraps.holderKind, 'account'),
            eq(vaultKeyWraps.holderId, accountId),
            // 1 つ前の画面は、知らない種類が混じると、応答ごと断る
            eq(vaults.kind, 'personal'),
          ),
        ),
  };
}

/** 共有の保管庫の人についての条件。household が自分の表を読んで組み立て、app/ が渡す */
type HouseholdCondition = (accountId: string | SQL, vaultId: SQL) => SQL;

/**
 * ほかのコンテキストの文に入れる、アカウントが保管庫を開ける条件。app/ が渡す。
 * 自分だけの保管庫は、いまの版の鍵の包みがあること。共有の保管庫は、いまのメンバーであること
 */
export const vaultOpenable = (memberOf: HouseholdCondition) => vaultWhere(memberOf);

/**
 * 保管庫に書ける条件。自分だけの保管庫は、開ける条件と同じ。共有の保管庫は、オーナーか
 * 編集できるメンバーであること。「見るだけ」の人も鍵を持つので、書く文のすべてに入れて断る
 */
export const vaultWritable = (editorOf: HouseholdCondition) => vaultWhere(editorOf);

/**
 * 保管庫のものを、すぐに完全に消せる条件。自分だけの保管庫は、開ける条件と同じ。共有の保管庫は、
 * 本人が入れたものかどうかで変わる
 */
export const vaultErasable =
  (eraserOf: (accountId: string | SQL, vaultId: SQL, isOwn: SQL) => SQL) =>
  (accountId: string | SQL, vaultId: string | SQL, isOwn: SQL): SQL =>
    vaultWhere((account, vault) => eraserOf(account, vault, isOwn))(accountId, vaultId);

/** 記録を、保管庫の外へ移せる条件。`vaultErasable` と同じ形で、共有の保管庫で許す人だけが違う */
export const vaultMovable = vaultErasable;

/** ほかの人と使う保管庫か */
export const vaultShared = (vaultId: string | SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM vaults AS opened WHERE opened.id = ${vaultId} AND opened.kind = 'household')`;

/**
 * アカウントが開ける保管庫の ID を選ぶ問い合わせ。`vaultOpenable` と同じ条件で、保管庫の側からではなく、
 * 人の側から引く
 * @param joinedBy その人がいま入っている共有の保管庫。household が組み立てる
 */
export const openableVaults =
  (joinedBy: (accountId: string | SQL) => SQL) =>
  (accountId: string | SQL): SQL =>
    sql`SELECT held.vault_id FROM vault_key_wraps AS held JOIN vaults AS opened ON opened.id = held.vault_id AND opened.key_version = held.key_version WHERE held.holder_kind = 'account' AND held.holder_id = ${accountId} AND opened.kind = 'personal' UNION ALL ${joinedBy(accountId)}`;

function vaultWhere(inHousehold: HouseholdCondition) {
  /** @param keyVersion 渡せば、保管庫のいまの鍵の版と同じことも確かめる */
  return (accountId: string | SQL, vaultId: string | SQL, keyVersion?: number | SQL): SQL =>
    openable(
      vaultId,
      keyVersion,
      sql`CASE opened.kind WHEN 'personal' THEN ${wrapHeld(accountId)} WHEN 'household' THEN ${inHousehold(accountId, sql`opened.id`)} ELSE 0 END`,
    );
}

/** 自分だけの保管庫に限る。共有の保管庫を指していれば、開けないものと同じに断る */
export function personalVaultOpenable(
  accountId: string | SQL,
  vaultId: string | SQL,
  keyVersion?: number | SQL,
): SQL {
  return openable(vaultId, keyVersion, sql`opened.kind = 'personal' AND ${wrapHeld(accountId)}`);
}

/** ほかのコンテキストの文に入れる、その人の自分だけの保管庫の ID。なければ NULL */
export const personalVaultOf = (accountId: string): SQL =>
  sql`(SELECT opened.id FROM vault_key_wraps AS held JOIN vaults AS opened ON opened.id = held.vault_id AND opened.key_version = held.key_version WHERE held.holder_kind = 'account' AND held.holder_id = ${accountId} AND opened.kind = 'personal' LIMIT 1)`;

/** @param allowed `opened` という名前の、保管庫の行についての条件 */
function openable(vaultId: string | SQL, keyVersion: number | SQL | undefined, allowed: SQL): SQL {
  const current = keyVersion === undefined ? sql`` : sql` AND opened.key_version = ${keyVersion}`;
  return sql`EXISTS (SELECT 1 FROM vaults AS opened WHERE opened.id = ${vaultId}${current} AND ${allowed})`;
}

const wrapHeld = (accountId: string | SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM vault_key_wraps AS held WHERE held.holder_kind = 'account' AND held.holder_id = ${accountId} AND held.vault_id = opened.id AND held.key_version = opened.key_version)`;

/** 登録で vault の表に書く文。identity の文と 1 つの batch で流す (docs/architecture.md) */
export function personalVaultStatements(
  d1: D1Database,
  { id, keyWrap, ownerId, createdAt }: NewVault,
): BatchItem<'sqlite'>[] {
  const db = drizzle(d1);
  const keyVersion = FIRST_VAULT_KEY_VERSION;
  return [
    db.insert(vaults).values({ id, kind: 'personal', keyVersion, createdAt }),
    db.insert(vaultKeyWraps).values({
      holderKind: 'account',
      holderId: ownerId,
      vaultId: id,
      keyVersion,
      wrap: keyWrap,
      createdAt,
    }),
  ];
}

/**
 * 消えるアカウントの、自分だけの保管庫を消す文。鍵の包みも一緒に消える。
 * @param accountIds アカウントの ID を選ぶ問い合わせ。identity が組み立てる
 */
export function deletePersonalVaults(d1: D1Database, accountIds: SQL): BatchItem<'sqlite'> {
  return drizzle(d1)
    .delete(vaults)
    .where(
      sql`${vaults.kind} = 'personal' AND ${vaults.id} IN (SELECT held.vault_id FROM vault_key_wraps AS held WHERE held.holder_kind = 'account' AND held.holder_id IN (${accountIds}))`,
    );
}

/**
 * エージェントのトークンで包んだ鍵を置く文。agent の文と 1 つの batch で流す
 * @param when 同じ batch で、トークンが書けたか
 */
export function addAgentWrap(d1: D1Database, held: AgentKeyWrap, when: SQL): BatchItem<'sqlite'> {
  const { tokenId, vaultId, keyVersion, keyWrap, createdAt } = held;
  return drizzle(d1)
    .insert(vaultKeyWraps)
    .select(
      sql`SELECT 'agent', ${tokenId}, ${vaultId}, ${keyVersion}, ${keyWrap}, ${createdAt} WHERE ${when}`,
    );
}

/** 同じ包みが、もう置いてあるか */
export function agentWrapHeld({ tokenId, vaultId, keyVersion, keyWrap }: AgentKeyWrap): SQL {
  return sql`EXISTS (SELECT 1 FROM ${vaultKeyWraps} WHERE ${vaultKeyWraps.holderKind} = 'agent' AND ${vaultKeyWraps.holderId} = ${tokenId} AND ${vaultKeyWraps.vaultId} = ${vaultId} AND ${vaultKeyWraps.keyVersion} = ${keyVersion} AND ${vaultKeyWraps.wrap} = ${keyWrap})`;
}

/** ほかのコンテキストの文に入れる、トークンで包んだ鍵を選ぶ式。なければ NULL */
export function agentWrapOf(tokenId: SQL, vaultId: SQL, keyVersion: SQL): SQL<string | null> {
  return sql`(SELECT ${vaultKeyWraps.wrap} FROM ${vaultKeyWraps} WHERE ${vaultKeyWraps.holderKind} = 'agent' AND ${vaultKeyWraps.holderId} = ${tokenId} AND ${vaultKeyWraps.vaultId} = ${vaultId} AND ${vaultKeyWraps.keyVersion} = ${keyVersion})`;
}

/** @param tokenIds トークンの ID を選ぶ問い合わせ。agent が組み立てる */
export function removeAgentWraps(d1: D1Database, tokenIds: SQL): BatchItem<'sqlite'> {
  return drizzle(d1)
    .delete(vaultKeyWraps)
    .where(
      sql`${vaultKeyWraps.holderKind} = 'agent' AND ${vaultKeyWraps.holderId} IN (${tokenIds})`,
    );
}

export function vaultExists(vaultId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM vaults AS known WHERE known.id = ${vaultId})`;
}

/** ほかのコンテキストの文に入れる、保管庫のいまの鍵の版。なければ NULL */
export function keyVersionOf(vaultId: SQL): SQL<number> {
  return sql`(SELECT locked.key_version FROM vaults AS locked WHERE locked.id = ${vaultId})`;
}

/** ほかのコンテキストの文に入れる、いまの版の鍵の、その人の包み。なければ NULL */
export function keyWrapOf(kind: SharedWrap, accountId: SQL, vaultId: SQL): SQL<string | null> {
  // 種類は、コードの中の決まった文字だけ
  return sql`(SELECT held.wrap FROM vault_key_wraps AS held JOIN vaults AS locked ON locked.id = held.vault_id AND locked.key_version = held.key_version WHERE held.holder_kind = ${sql.raw(`'${kind}'`)} AND held.holder_id = ${accountId} AND held.vault_id = ${vaultId})`;
}

/** 共有の保管庫と、作った人の包みを置く文。household の文と 1 つの batch で流す */
export function addHouseholdVault(
  d1: D1Database,
  { id, keyWrap, ownerId, createdAt }: NewVault,
  when: SQL,
): BatchItem<'sqlite'>[] {
  const db = drizzle(d1);
  const keyVersion = FIRST_VAULT_KEY_VERSION;
  return [
    db
      .insert(vaults)
      .select(sql`SELECT ${id}, 'household', ${keyVersion}, ${createdAt}, NULL, 0 WHERE ${when}`),
    db
      .insert(vaultKeyWraps)
      .select(
        sql`SELECT 'shared', ${ownerId}, ${id}, ${keyVersion}, ${keyWrap}, ${createdAt} WHERE ${when}`,
      ),
  ];
}

/** オーナーが、参加した人に渡す包みを置く文 */
export function addMemberWrap(
  d1: D1Database,
  { accountId, vaultId, keyVersion, keyWrap, createdAt }: HouseholdKeyWrap,
  when: SQL,
): BatchItem<'sqlite'> {
  return drizzle(d1)
    .insert(vaultKeyWraps)
    .select(
      sql`SELECT 'member', ${accountId}, ${vaultId}, ${keyVersion}, ${keyWrap}, ${createdAt} WHERE ${when}`,
    );
}

/** 本人の AK から導いた鍵で包み直したものを置く文。もうあれば、置き直す */
export function putSharedWrap(
  d1: D1Database,
  { accountId, vaultId, keyVersion, keyWrap, createdAt }: HouseholdKeyWrap,
  when: SQL,
): BatchItem<'sqlite'> {
  const { holderKind, holderId, vaultId: vault, keyVersion: version } = vaultKeyWraps;
  return drizzle(d1)
    .insert(vaultKeyWraps)
    .select(
      sql`SELECT 'shared', ${accountId}, ${vaultId}, ${keyVersion}, ${keyWrap}, ${createdAt} WHERE ${when}`,
    )
    .onConflictDoUpdate({
      target: [holderKind, holderId, vault, version],
      set: { wrap: sql`excluded.wrap`, createdAt: sql`excluded.created_at` },
    });
}

/** オーナーから届いた包みを消す文 */
export function removeMemberWrap(
  d1: D1Database,
  {
    accountId,
    vaultId,
    keyVersion,
  }: Pick<HouseholdKeyWrap, 'accountId' | 'vaultId' | 'keyVersion'>,
  when: SQL,
): BatchItem<'sqlite'> {
  return drizzle(d1)
    .delete(vaultKeyWraps)
    .where(
      sql`${vaultKeyWraps.holderKind} = 'member' AND ${vaultKeyWraps.holderId} = ${accountId} AND ${vaultKeyWraps.vaultId} = ${vaultId} AND ${vaultKeyWraps.keyVersion} = ${keyVersion} AND ${when}`,
    );
}

interface KeyRotation {
  readonly vaultId: SQL;
  readonly ownerId: string;
  readonly keyVersion: number;
  readonly nextKeyVersion: number;
  /** オーナーの AK から導いた鍵で包んだ、新しい鍵 */
  readonly keyWrap: string;
  /** 新しい鍵で暗号化した、いまの版の鍵 */
  readonly previousKey: string;
  /** 残る人の `accountId` と、新しい鍵の `keyWrap` の並びの JSON */
  readonly members: string;
  readonly createdAt: number;
}

/**
 * 共有の保管庫の鍵を入れ替える文。household の文と 1 つの batch で流す。
 *
 * `begin` を先に置く。書けたかどうかは `begun` で分かり、`finish` までの間の文の条件に入れる。
 * 送り直しでは、保管庫の版がもう進んでいるので `begun` にならない。`finish` は最後に置く。
 * @param when 入れ替えてよいか
 */
export function rotateKey(d1: D1Database, rotation: KeyRotation, when: SQL) {
  const db = drizzle(d1);
  const { vaultId, ownerId, keyVersion, nextKeyVersion, keyWrap, createdAt } = rotation;
  const begun = sql`EXISTS (SELECT 1 FROM vault_key_wraps AS fresh JOIN vaults AS locked ON locked.id = fresh.vault_id WHERE fresh.holder_kind = 'shared' AND fresh.holder_id = ${ownerId} AND fresh.vault_id = ${vaultId} AND fresh.key_version = ${nextKeyVersion} AND fresh.wrap = ${keyWrap} AND locked.key_version = ${keyVersion})`;
  return {
    begin: db
      .insert(vaultKeyWraps)
      .select(
        sql`SELECT 'shared', ${ownerId}, ${vaultId}, ${nextKeyVersion}, ${keyWrap}, ${createdAt} WHERE ${when}`,
      ),
    begun,
    finish: [
      db
        .insert(vaultKeyWraps)
        .select(
          sql`SELECT 'member', kept.value ->> 'accountId', ${vaultId}, ${nextKeyVersion}, kept.value ->> 'keyWrap', ${createdAt} FROM json_each(${rotation.members}) AS kept WHERE ${begun}`,
        ),
      // 前の版の鍵は、保管庫がある間は消さない
      db
        .insert(vaultKeyWraps)
        .select(
          sql`SELECT 'household-key', ${vaultId}, ${vaultId}, ${nextKeyVersion}, ${rotation.previousKey}, ${createdAt} WHERE ${begun}`,
        ),
      db
        .delete(vaultKeyWraps)
        .where(
          sql`${vaultKeyWraps.vaultId} = ${vaultId} AND ${vaultKeyWraps.holderKind} <> 'household-key' AND ${vaultKeyWraps.keyVersion} <> ${nextKeyVersion} AND ${begun}`,
        ),
      db
        .update(vaults)
        .set({ keyVersion: nextKeyVersion })
        .where(sql`${vaults.id} = ${vaultId} AND ${begun}`),
    ] satisfies BatchItem<'sqlite'>[],
  };
}

/**
 * ほかのコンテキストの文に入れる、前の版の鍵の並びの JSON。古い順
 * @param firstVersion はじめの鍵の版。使い回す文では、値として渡す
 */
export function previousKeysOf(
  vaultId: SQL,
  firstVersion: number | SQL = FIRST_VAULT_KEY_VERSION,
): SQL<string> {
  return sql`(SELECT json_group_array(json_object('keyVersion', chained.key_version, 'previousVersion', chained.previous_version, 'key', chained.wrap)) FROM (SELECT linked.key_version, linked.wrap, lag(linked.key_version, 1, ${firstVersion}) OVER (ORDER BY linked.key_version) AS previous_version FROM vault_key_wraps AS linked WHERE linked.holder_kind = 'household-key' AND linked.holder_id = ${vaultId} AND linked.vault_id = ${vaultId} ORDER BY linked.key_version) AS chained)`;
}

/**
 * 共有の保管庫を出る人の、鍵の包みを消す文。その人のトークンで包んだものも消す
 * @param accountIds アカウントの ID を選ぶ問い合わせ
 * @param tokenIds その人たちのトークンの ID を選ぶ問い合わせ。agent が組み立てる
 * @param vaultId 省けば、共有の保管庫のすべて
 */
export function removeHouseholdWraps(
  d1: D1Database,
  { accountIds, tokenIds, vaultId }: { accountIds: SQL; tokenIds: SQL; vaultId?: SQL },
  when: SQL,
): BatchItem<'sqlite'> {
  const here =
    vaultId === undefined
      ? sql`${vaultKeyWraps.vaultId} IN (SELECT shared.id FROM vaults AS shared WHERE shared.kind = 'household')`
      : sql`${vaultKeyWraps.vaultId} = ${vaultId}`;
  return drizzle(d1)
    .delete(vaultKeyWraps)
    .where(
      sql`((${vaultKeyWraps.holderKind} IN ('member', 'shared') AND ${vaultKeyWraps.holderId} IN (${accountIds})) OR (${vaultKeyWraps.holderKind} = 'agent' AND ${vaultKeyWraps.holderId} IN (${tokenIds}))) AND ${here} AND ${when}`,
    );
}

/** 共有の保管庫を消す文。記録・招待・知らせ・鍵の包みも一緒に消える */
export function deleteHouseholdVaults(d1: D1Database, vaultIds: SQL): BatchItem<'sqlite'> {
  return drizzle(d1)
    .delete(vaults)
    .where(sql`${vaults.kind} = 'household' AND ${vaults.id} IN (${vaultIds})`);
}
