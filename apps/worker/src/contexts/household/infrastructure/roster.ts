import { FIRST_VAULT_KEY_VERSION } from '@torisetsu/domain/vault';
import { type SQL, sql } from 'drizzle-orm';
import type { NewRoster, StoredRoster } from '../application/ports.ts';
import { latestOf } from './conditions.ts';
import { households } from './schema.ts';

// 名簿 (docs/stage-5.md の「名簿」)。households の行に置くので、ほかの列と一緒に書ける

/** `roster` の列に置く形。印は、アカウントの ID ごと */
interface RosterColumn {
  readonly term: number;
  readonly keyVersion: number;
  readonly content: string;
  readonly seals: Readonly<Record<string, string>>;
}

/** 前の版の続きか。渡さなければ、確かめることはない */
export const rosterFollows = (vaultId: SQL, roster: NewRoster | undefined): SQL =>
  roster
    ? sql`${latestOf(sql`(SELECT listed.roster_version FROM households AS listed WHERE listed.vault_id = ${vaultId})`, vaultId)} + 1 = ${roster.version}`
    : sql`1`;

/**
 * households の行に書く値。渡さなければ、前のものを残す
 * @param keyVersion 名簿を暗号化した鍵の版
 */
export function rosterValues(roster: NewRoster | undefined, keyVersion: number) {
  if (!roster) return {};
  return {
    // 印に入れた代は、いまのオーナーの代
    roster: sql`json_set(${partsOf(roster, keyVersion)}, '$.term', ${households.term})`,
    rosterVersion: roster.version,
  };
}

/** 作るときの、`roster` と `roster_version` の列の値 */
export const firstRoster = (roster: NewRoster | undefined): SQL =>
  roster
    ? sql`json_set(${partsOf(roster, FIRST_VAULT_KEY_VERSION)}, '$.term', 1), ${roster.version}`
    : sql`NULL, 0`;

function partsOf({ content, seals }: NewRoster, keyVersion: number): string {
  const byAccount = Object.fromEntries(seals.map(({ accountId, seal }) => [accountId, seal]));
  return JSON.stringify({ keyVersion, content, seals: byAccount });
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
