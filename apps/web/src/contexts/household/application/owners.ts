import {
  CryptoError,
  type ExchangeKeyPair,
  handoverKeyFrom,
  type NamedContact,
  type NotedManager,
  type NotedMember,
  openHandover,
  openTakeover,
  recordKeyFromVaultKey,
} from '@torisetsu/crypto';
import { shownHouseholdName } from '@torisetsu/domain/household';
import { type HouseholdKeys, isOlderRoster, withoutLaterRosters } from '../../vault/index.ts';
import { isSameKey } from './noted.ts';
import { HouseholdError, type HandoverMessage, type StoredHousehold } from './ports.ts';

// オーナーの代をたどる (docs/stage-5.md の「オーナーを譲る」と docs/takeover.md)。だれがオーナーかは、サーバーの答えではなく、
// 参加したときに確かめた人から、伝言を 1 つずつ開いて決める

/** 確かめたオーナーを代の順に。最後が、いまのオーナー */
export type OwnerChain = readonly NotedManager[];

/** 端末に置く、オーナーの分 */
export type Owners = Pick<HouseholdKeys, 'manager' | 'former' | 'ownerFloor'>;

export const chainOf = ({
  manager,
  former = [],
}: Pick<HouseholdKeys, 'manager' | 'former'>): OwnerChain => [...former, manager];

/** @param ownerFloor 前のオーナーに戻ったと確かめたときの、版の下限 */
export function toOwners(chain: OwnerChain, ownerFloor: number | undefined): Owners {
  const manager = chain.at(-1);
  if (!manager) throw new HouseholdError('unverified');
  const former = chain.slice(0, -1);
  return {
    manager,
    ...(former.length > 0 && { former }),
    ...(ownerFloor !== undefined && { ownerFloor }),
  };
}

/** その版の鍵を配ったオーナー。譲ったときの版までは、前のオーナーが配ったもの */
export const distributorOf = (chain: OwnerChain, keyVersion: number): NotedManager | undefined =>
  chain.find(({ lastKeyVersion = Infinity }) => keyVersion <= lastKeyVersion);

/** 伝言を受け取る人 */
export interface Reader {
  readonly accountId: string;
  readonly exchange: ExchangeKeyPair;
  /** この端末に前からあるもの */
  readonly held: Pick<HouseholdKeys, 'vault' | 'seen'> | undefined;
  /** その版の鍵。端末にあるか、`chain` のオーナーから届いた包みで開けるものだけを返す */
  readonly keyAt: (
    chain: OwnerChain,
    keyVersion: number,
    keyWrap: StoredHousehold['keyWrap'],
  ) => Promise<CryptoKey>;
}

type Told = Pick<StoredHousehold, 'id' | 'term' | 'keyVersion' | 'handoverMessages'>;

/**
 * 届いた伝言を、代の順にたどる。どれも、1 つ前までに確かめたオーナーの鍵で開く。1 つでも開けなければ止める
 * @returns 新しい伝言がなければ、`chain` のまま
 */
export async function followHandovers(
  reader: Reader,
  found: Told,
  chain: OwnerChain,
): Promise<OwnerChain> {
  const { accountId, exchange } = reader;
  let followed = chain;
  for (;;) {
    const current = followed.at(-1);
    if (!current) throw new HouseholdError('unverified');
    if (current.term >= found.term) return followed;
    const message = nextMessage(found, current.term);
    if (!message || message.term > found.term) throw new HouseholdError('owner-changed');
    const { manager } = await open(reader, found, followed, message);
    const known = [...followed, { account: accountId, publicKey: exchange.publicKey }].find(
      ({ account }) => account === manager.account,
    );
    // 鍵の組は替えない。前に確かめた人と公開鍵が違えば、同じ人ではない
    if (known && !isSameKey(known, manager)) throw new HouseholdError('owner-changed');
    const { keyVersion, term } = message;
    // 譲ったときの版は、いまの版を超えない。超えるものを覚えると、前のオーナーが、これからの鍵を配り続けられる
    const lastBefore = followed.at(-2)?.lastKeyVersion ?? 0;
    if (keyVersion < lastBefore || keyVersion > found.keyVersion) {
      throw new HouseholdError('owner-changed');
    }
    followed = [
      ...followed.slice(0, -1),
      { ...current, lastKeyVersion: keyVersion },
      { ...withShownName(manager), term },
    ];
  }
}

/**
 * 自分がオーナーになったときに伝えられた、ほかのメンバーの公開鍵と、前のオーナーが確かめたときの名前。
 * もう受け入れた伝言を開き直すので、見たことのある名簿とは比べない。控えを書けないうちに、自分の代の名簿を
 * 書いていることがある
 */
export async function membersTold(
  reader: Reader,
  found: Told,
  chain: OwnerChain,
): Promise<readonly NotedMember[]> {
  const manager = chain.at(-1);
  const message = found.handoverMessages.find(({ term }) => term === manager?.term);
  // 同じ代の、断られた前の伝言を出し直されても使わない
  if (!message || message.keyVersion !== chain.at(-2)?.lastKeyVersion) {
    throw new HouseholdError('owner-changed');
  }
  const { members = [] } = await open(
    { ...reader, held: undefined },
    found,
    chain.slice(0, -1),
    message,
  );
  return members.filter(({ account }) => account !== reader.accountId).map(withShownName);
}

/** ほかの人の端末が書いた名前なので、決まりに合わせてから覚える */
function withShownName({ account, publicKey, name: told }: NamedContact): NamedContact {
  const name = told === undefined ? undefined : shownHouseholdName(told);
  return { account, publicKey, ...(name !== undefined && { name }) };
}

/**
 * サーバーを前の時点に戻したので、見たことのある版より前に戻っていてよい。次に書く版は、必ず
 * `versionFloor` を超えるので、見たことのある版と、番号が重ならない
 */
export const isMovedBack = (
  { versionFloor }: Pick<StoredHousehold, 'versionFloor'>,
  before: HouseholdKeys | undefined,
): boolean =>
  versionFloor >
  Math.max(
    before?.vault?.keyVersion ?? 0,
    before?.manager.term ?? 0,
    ...Object.values(before?.seen ?? {}),
  );

/**
 * サーバーを前の時点に戻したので、オーナーに戻った人。前に確かめた、前の代のオーナーに限る。
 * 本人に確かめてもらうまで、その人の鍵を使わない
 * @returns 戻っていなければ null
 */
export function returnedOwner(
  found: Pick<StoredHousehold, 'managerId' | 'term' | 'versionFloor' | 'handoverMessages'>,
  before: HouseholdKeys | undefined,
): NotedManager | null {
  if (!before || !isMovedBack(found, before)) return null;
  const { manager, former = [] } = before;
  if (found.term < manager.term) {
    return (
      former.find(({ account, term }) => account === found.managerId && term === found.term) ?? null
    );
  }
  // つながらない間に、戻して、また譲った
  const next = found.term > manager.term ? nextMessage(found, manager.term) : undefined;
  if (!next) return null;
  if (next.takeover) {
    // 引き継いだ伝言の `managerId` は新しいオーナー。その前のオーナーは、名簿の代で分かる
    const { term } = next.takeover.roster;
    return former.find((owner) => owner.term === term) ?? null;
  }
  if (next.managerId === manager.account) return null;
  return former.findLast(({ account }) => account === next.managerId) ?? null;
}

/** サーバーを前の時点に戻した後に、オーナーが引き継がれたと言われている */
export const isTakenAfter = (
  found: Pick<StoredHousehold, 'term' | 'handoverMessages'>,
  before: Pick<HouseholdKeys, 'manager'> | undefined,
): boolean =>
  before !== undefined &&
  found.term > before.manager.term &&
  nextMessage(found, before.manager.term)?.takeover != null;

/** 戻った人を、いまのオーナーとして覚える。その人より後の代は取り除く */
export function withReturned(
  before: HouseholdKeys,
  returned: NotedManager,
  versionFloor: number,
): HouseholdKeys {
  const { account, publicKey, term } = returned;
  const earlier = chainOf(before).filter((owner) => owner.term < term);
  const kept = { ...before };
  delete kept.former;
  // 取り除いた代の名簿と比べると、この後の引き継ぎを受け取れない
  const seen = withoutLaterRosters(before.seen, term);
  return {
    ...kept,
    ...(seen && { seen }),
    ...toOwners([...earlier, { account, publicKey, term }], versionFloor),
  };
}

const nextMessage = (
  { handoverMessages }: Pick<StoredHousehold, 'handoverMessages'>,
  after: number,
): HandoverMessage | undefined =>
  handoverMessages.filter(({ term }) => term > after).sort((a, b) => a.term - b.term)[0];

/** @param chain その伝言の前までに確かめたオーナー。最後が、そのときのオーナー */
async function open(
  { accountId, exchange, held, keyAt }: Reader,
  { id: vault }: Told,
  chain: OwnerChain,
  { term, keyVersion, content, takeover }: HandoverMessage,
) {
  const former = chain.at(-1);
  if (!former) throw new HouseholdError('owner-changed');
  const context = { vault, recipient: accountId, term, keyVersion };
  try {
    if (!takeover) {
      return await openHandover(
        await handoverKeyFrom(former.publicKey, exchange),
        context,
        content,
      );
    }
    const { roster, keyWrap } = takeover;
    // 外した後や選び直した後の、前の名簿を使わせない。いちばん新しい鍵の、いちばん新しい名簿だけを使う
    if (
      roster.keyVersion !== keyVersion ||
      keyVersion < (held?.vault?.keyVersion ?? 0) ||
      isOlderRoster(held?.seen, roster)
    ) {
      throw new HouseholdError('owner-changed');
    }
    const key = await keyAt(chain, keyVersion, keyWrap);
    return await openTakeover(
      await recordKeyFromVaultKey(key),
      former,
      exchange,
      { ...context, roster },
      { message: content, roster: roster.content, seal: roster.seal },
    );
  } catch (error) {
    throw error instanceof CryptoError ? new HouseholdError('owner-changed') : error;
  }
}
