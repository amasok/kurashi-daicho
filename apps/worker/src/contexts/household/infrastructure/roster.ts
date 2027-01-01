import { FIRST_VAULT_KEY_VERSION } from '@torisetsu/domain/vault';
import { type SQL, sql } from 'drizzle-orm';
import type { NewRoster, StoredRoster } from '../application/ports.ts';
import { checked, latestOf } from './conditions.ts';
import { households } from './schema.ts';
import { chosen } from './takeovers.ts';

// 名簿 (docs/stage-5.md の「名簿」)。households の行に置くので、ほかの列と一緒に書ける

/** `roster` の列に置く形。印は、アカウントの ID ごと */
interface RosterColumn {
  readonly term: number;
  readonly keyVersion: number;
  readonly content: string;
  readonly seals: Readonly<Record<string, string>>;
}

/** 前の版の続きで、あとを頼む人がいま選べる人か。渡さなければ、確かめることはない */
export const rosterFollows = (vaultId: SQL, roster: NewRoster | undefined): SQL =>
  roster
    ? sql`${successorFits(vaultId, roster)} AND ${latestOf(sql`(SELECT listed.roster_version FROM households AS listed WHERE listed.vault_id = ${vaultId})`, vaultId)} + 1 = ${roster.version}`
    : sql`1`;

/**
 * オーナーのほかの、いまも「編集できる」メンバー。戻した後は、取り消した人が名簿に戻っていることがあるので、
 * 確かめ直しが済むまで書き写させない。切り離されたかは見ない。作り直しただけでは、選んだことを消さないため
 */
const successorFits = (vaultId: SQL, { successor }: NewRoster): SQL =>
  successor === undefined
    ? sql`1`
    : sql`${checked(vaultId)} AND EXISTS (SELECT 1 FROM household_members AS next JOIN households AS host ON host.vault_id = next.vault_id WHERE next.vault_id = ${vaultId} AND next.account_id = ${successor} AND next.account_id IS NOT host.manager_id AND next.role = 'edit' AND next.ended_at IS NULL)`;

/**
 * households の行に書く値。渡さなければ、前のものを残す。
 * 書けるのはオーナーだけなので、引き継ぎの申し出も取りやめになる
 * @param keyVersion 名簿を暗号化した鍵の版
 */
export function rosterValues(roster: NewRoster | undefined, keyVersion: number) {
  if (!roster) return {};
  return {
    // 印に入れた代は、いまのオーナーの代
    roster: sql`json_set(${partsOf(roster, keyVersion)}, '$.term', ${households.term})`,
    rosterVersion: roster.version,
    ...chosen(roster.successor),
  };
}

/** 作るときの、`roster` と `roster_version` の列の値 */
export const firstRoster = (roster: NewRoster | undefined): SQL =>
  roster
    ? sql`json_set(${partsOf(roster, FIRST_VAULT_KEY_VERSION)}, '$.term', 1), ${roster.version}`
    : sql`NULL, 0`;

/** 中身に書いた「あとを頼む人」も置く。足す前のコードが書いた名簿には、項目がない */
function partsOf({ content, seals, successor }: NewRoster, keyVersion: number): string {
  const byAccount = Object.fromEntries(seals.map(({ accountId, seal }) => [accountId, seal]));
  return JSON.stringify({ keyVersion, content, seals: byAccount, successor });
}

/** その人に返す名簿。ほかの人への印は返さない */
export function toRoster(
  column: string | null,
  version: number,
  accountId: string,
): StoredRoster | null {
  if (column === null) return null;
  const { term, keyVersion, content, seals } = JSON.parse(column) as RosterColumn;
  return { version, term, keyVersion, content, seal: seals[accountId] ?? null };
}
