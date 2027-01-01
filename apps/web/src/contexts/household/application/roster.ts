import {
  type NotedManager,
  type NotedMember,
  openRoster,
  recordKeyFromVaultKey,
  type Roster,
  rosterSealKeyFrom,
  sealRoster,
  type Successor,
} from '@torisetsu/crypto';
import {
  type HouseholdKeys,
  isOlderRoster,
  type OpenedVault,
  ROSTER_SEEN as SEEN,
} from '../../vault/index.ts';
import { nextVersion, type OwnKeys } from './keys.ts';
import { isSameKey } from './noted.ts';
import { chainOf } from './owners.ts';
import type { NewRoster, StoredHousehold } from './ports.ts';

// 名簿。オーナーが確かめた全員の並び。サーバーが人を混ぜて見せるのに、ほかの人も気づけるようにする

/**
 * @param vault 名簿を暗号化する鍵の保管庫
 * @param others 自分のほかの全員。名前で招いている人も入れる。名前は、あとを頼む人を選んでいる間だけ書く
 * @param successor あとを頼む人。選んでいなければ渡さない。サーバーは、選んだことを消す
 */
export async function newRoster(
  { accountId, exchange }: Pick<OwnKeys, 'accountId' | 'exchange'>,
  { id, keyVersion, key }: OpenedVault,
  { term, version }: { readonly term: number; readonly version: number },
  others: readonly NotedMember[],
  successor?: Successor,
): Promise<NewRoster> {
  const { roster, seals } = await sealRoster(
    await recordKeyFromVaultKey(key),
    { account: accountId, keyPair: exchange },
    { vault: id, keyVersion, term, version },
    [{ account: accountId, publicKey: exchange.publicKey }, ...others],
    successor,
    true,
  );
  return {
    version,
    content: roster,
    seals: seals.map(({ account, seal }) => ({ accountId: account, seal })),
    ...(successor && { successor: successor.account }),
  };
}

/** 見たことのある名簿の版を、代ごとに覚える */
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
 * その名簿を作った、確かめたオーナー。譲り受けた人が次に鍵を開くまでは、前の代のものを使う
 * @returns 名簿がないか、見たことのあるものより古いか、確かめていない人のものなら undefined
 */
export function authorOf(
  { keyVersion, roster }: Pick<StoredHousehold, 'keyVersion' | 'roster'>,
  keys: HouseholdKeys,
): NotedManager | undefined {
  // 鍵を入れ替えた後の、前の名簿には、外した人が残っている
  if (!roster || roster.keyVersion !== keyVersion || keys.vault?.keyVersion !== keyVersion) {
    return undefined;
  }
  if (isOlderRoster(keys.seen, roster)) return undefined;
  return chainOf(keys).find((owner) => owner.term === roster.term);
}

/** 自分への印で開けた、いまの版の鍵の名簿 */
export interface OpenedRoster extends Roster {
  /** 見たことのある版に足すもの */
  readonly seen: Readonly<Record<string, number>>;
}

/** @returns 名簿がないか、使えなければ null */
export async function openCurrentRoster(
  accountId: string,
  found: StoredHousehold,
  keys: HouseholdKeys,
): Promise<OpenedRoster | null> {
  const author = authorOf(found, keys);
  const { id, keyVersion, roster } = found;
  const { vault, exchange } = keys;
  if (!author || !vault || !roster?.seal) return null;
  const { term, version, content, seal } = roster;
  try {
    const opened = await openRoster(
      await recordKeyFromVaultKey(vault.key),
      await rosterSealKeyFrom(author.publicKey, exchange),
      { vault: id, keyVersion, term, version, recipient: accountId },
      { roster: content, seal },
    );
    return { ...opened, seen: { [`${SEEN}${String(term)}`]: version } };
  } catch {
    return null;
  }
}

/**
 * いまのオーナーが選んだ、あとを頼む人 (docs/takeover.md)。名簿とサーバーの言う人が同じときだけ。
 * 選ばれた人を下げた後は名簿にだけ、1 つ前のコードに戻していた間はサーバーにだけ、前の人が残る
 */
export const chosenIn = (
  { term, needsCheck, roster: stored, successor: told }: StoredHousehold,
  roster: Roster | null,
): Successor | undefined => {
  const chosen = roster?.successor;
  const isCurrent = !needsCheck && stored?.term === term;
  return isCurrent && chosen?.account === told ? chosen : undefined;
};

/**
 * 次の名簿に書き写す、あとを頼む人。自分への印で開けた名簿から取り、サーバーの言う値は写さない
 * @param members 次の名簿に載せる人
 */
export async function keptSuccessor(
  accountId: string,
  found: StoredHousehold,
  keys: HouseholdKeys,
  members: readonly NotedMember[],
): Promise<Successor | undefined> {
  const successor = chosenIn(found, await openCurrentRoster(accountId, found, keys));
  return members.some(
    (one) =>
      successor && one.account === successor.account && !one.isInvited && isSameKey(one, successor),
  )
    ? successor
    : undefined;
}
