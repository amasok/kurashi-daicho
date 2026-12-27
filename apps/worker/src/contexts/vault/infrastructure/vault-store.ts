import { FIRST_VAULT_KEY_VERSION } from '@torisetsu/domain/vault';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import type { AgentKeyWrap, NewVault, VaultStore } from '../application/ports.ts';
import { vaultKeyWraps, vaults } from './schema.ts';

/** 家族の保管庫の、いまの版の鍵の包み */
interface MemberKeyWrap {
  /** 受け取る人 */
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

/**
 * ほかのコンテキストの文に入れる、アカウントが保管庫を開ける条件。app/ が渡す。
 * 自分だけの保管庫は、いまの版の鍵の包みがあること。家族の保管庫は、いまのメンバーであること
 * @param memberOf household の表を読む条件。app/ が渡す
 */
export function vaultOpenable(memberOf: (accountId: string | SQL, vaultId: SQL) => SQL) {
  /** @param keyVersion 渡せば、保管庫のいまの鍵の版と同じことも確かめる */
  return (accountId: string | SQL, vaultId: string | SQL, keyVersion?: number | SQL): SQL =>
    openable(
      vaultId,
      keyVersion,
      sql`CASE opened.kind WHEN 'personal' THEN ${wrapHeld(accountId)} WHEN 'household' THEN ${memberOf(accountId, sql`opened.id`)} ELSE 0 END`,
    );
}

/** 自分だけの保管庫に限る。家族の保管庫を指していれば、開けないものと同じに断る */
export function personalVaultOpenable(
  accountId: string | SQL,
  vaultId: string | SQL,
  keyVersion?: number | SQL,
): SQL {
  return openable(vaultId, keyVersion, sql`opened.kind = 'personal' AND ${wrapHeld(accountId)}`);
}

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
export function keyWrapOf(
  kind: 'account' | 'member',
  accountId: SQL,
  vaultId: SQL,
): SQL<string | null> {
  // 種類は、コードの中の決まった文字だけ
  return sql`(SELECT held.wrap FROM vault_key_wraps AS held JOIN vaults AS locked ON locked.id = held.vault_id AND locked.key_version = held.key_version WHERE held.holder_kind = ${sql.raw(`'${kind}'`)} AND held.holder_id = ${accountId} AND held.vault_id = ${vaultId})`;
}

/** 家族の保管庫と、作った人の包みを置く文。household の文と 1 つの batch で流す */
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
      .select(sql`SELECT ${id}, 'household', ${keyVersion}, ${createdAt} WHERE ${when}`),
    db
      .insert(vaultKeyWraps)
      .select(
        sql`SELECT 'account', ${ownerId}, ${id}, ${keyVersion}, ${keyWrap}, ${createdAt} WHERE ${when}`,
      ),
  ];
}

/** 管理者が、参加した人に渡す包みを置く文 */
export function addMemberWrap(
  d1: D1Database,
  { accountId, vaultId, keyVersion, keyWrap, createdAt }: MemberKeyWrap,
  when: SQL,
): BatchItem<'sqlite'> {
  return drizzle(d1)
    .insert(vaultKeyWraps)
    .select(
      sql`SELECT 'member', ${accountId}, ${vaultId}, ${keyVersion}, ${keyWrap}, ${createdAt} WHERE ${when}`,
    );
}

/** 管理者から届いた包みを、本人の AK から導いた鍵の包みに替える文 */
export function replaceMemberWrap(
  d1: D1Database,
  { accountId, vaultId, keyVersion, keyWrap, createdAt }: MemberKeyWrap,
  when: SQL,
): BatchItem<'sqlite'>[] {
  const db = drizzle(d1);
  const mine = sql`${vaultKeyWraps.holderId} = ${accountId} AND ${vaultKeyWraps.vaultId} = ${vaultId} AND ${vaultKeyWraps.keyVersion} = ${keyVersion}`;
  return [
    db
      .insert(vaultKeyWraps)
      .select(
        sql`SELECT 'account', ${accountId}, ${vaultId}, ${keyVersion}, ${keyWrap}, ${createdAt} WHERE ${when}`,
      ),
    // 上の文が書けたときだけ消す。書けた後は `when` が成り立たないので、置いたものを見る
    db
      .delete(vaultKeyWraps)
      .where(
        sql`${vaultKeyWraps.holderKind} = 'member' AND ${mine} AND EXISTS (SELECT 1 FROM vault_key_wraps AS placed WHERE placed.holder_kind = 'account' AND placed.holder_id = ${accountId} AND placed.vault_id = ${vaultId} AND placed.key_version = ${keyVersion} AND placed.wrap = ${keyWrap})`,
      ),
  ];
}
