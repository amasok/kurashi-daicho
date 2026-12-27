import {
  type Contact,
  openRoster,
  recordKeyFromVaultKey,
  rosterSealKeyFrom,
  sealRoster,
} from '@torisetsu/crypto';
import type { HouseholdKeys, OpenedVault } from '../../vault/index.ts';
import { nextVersion, type OwnKeys } from './keys.ts';
import type { NewRoster, StoredHousehold } from './ports.ts';

// 名簿。オーナーが確かめた全員の並び。サーバーが人を混ぜて見せるのに、ほかの人も気づけるようにする

/**
 * @param vault 名簿を暗号化する鍵の保管庫
 * @param others 自分のほかの全員。名前で招いている人も入れる
 */
export async function newRoster(
  { accountId, exchange }: Pick<OwnKeys, 'accountId' | 'exchange'>,
  { id, keyVersion, key }: OpenedVault,
  { term, version }: { readonly term: number; readonly version: number },
  others: readonly Contact[],
): Promise<NewRoster> {
  const { roster, seals } = await sealRoster(
    await recordKeyFromVaultKey(key),
    { account: accountId, keyPair: exchange },
    { vault: id, keyVersion, term, version },
    [{ account: accountId, publicKey: exchange.publicKey }, ...others],
  );
  return {
    version,
    content: roster,
    seals: seals.map(({ account, seal }) => ({ accountId: account, seal })),
  };
}

/** 見たことのある名簿の版を、代ごとに覚える項目 */
const SEEN = 'roster:';

const seenIn = (seen: HouseholdKeys['seen'], term: number): number =>
  seen?.[`${SEEN}${String(term)}`] ?? 0;

/** 次に出す名簿の版。サーバーが前の版を返しても、前に出したものと同じ番号を使わない */
export const nextRosterVersion = (
  found: StoredHousehold,
  { seen }: Pick<HouseholdKeys, 'seen'>,
  term: number,
): number => nextVersion(found, Math.max(found.roster?.version ?? 0, seenIn(seen, term)));

/** 出した名簿の版を覚える */
export const withRoster = (
  term: number,
  { version }: Pick<NewRoster, 'version'>,
  keys: HouseholdKeys,
): HouseholdKeys => ({ ...keys, seen: { ...keys.seen, [`${SEEN}${String(term)}`]: version } });

/**
 * オーナーが確かめた人の ID
 * @returns 名簿がないか、使えなければ null。だれも確かめていないのと同じに扱う
 */
export async function readRoster(
  accountId: string,
  { id, keyVersion, roster }: StoredHousehold,
  { vault, exchange, manager, seen = {} }: HouseholdKeys,
): Promise<{
  readonly accounts: ReadonlySet<string>;
  readonly seen: Readonly<Record<string, number>>;
} | null> {
  // 鍵を入れ替えた後の、前の名簿には、外した人が残っている
  if (!roster?.seal || roster.keyVersion !== keyVersion || vault?.keyVersion !== keyVersion) {
    return null;
  }
  const { term, version, content, seal } = roster;
  // 確かめたオーナーの、いまの代のものだけを使う
  if (term !== manager.term || isOlder(seen, term, version)) return null;
  try {
    const members = await openRoster(
      await recordKeyFromVaultKey(vault.key),
      await rosterSealKeyFrom(manager.publicKey, exchange),
      { vault: id, keyVersion, term, version, recipient: accountId },
      { roster: content, seal },
    );
    return {
      accounts: new Set(members.map(({ account }) => account)),
      seen: { [`${SEEN}${String(term)}`]: version },
    };
  } catch {
    return null;
  }
}

/** (代, 版) の順で、見たことのあるものより前か */
const isOlder = (seen: NonNullable<HouseholdKeys['seen']>, term: number, version: number) =>
  Object.entries(seen).some(([item, last]) => {
    if (!item.startsWith(SEEN)) return false;
    const seenTerm = Number(item.slice(SEEN.length));
    return seenTerm > term || (seenTerm === term && last > version);
  });
