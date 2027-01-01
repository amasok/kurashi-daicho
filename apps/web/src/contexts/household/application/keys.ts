import {
  type AccountKey,
  createExchangeKeyPair,
  CryptoError,
  type ExchangeKeyPair,
  exchangeWrappingKeyFromAccountKey,
  type HouseholdNotes,
  importVaultKey,
  memberKeyFrom,
  type NotedManager,
  type NotedMember,
  type NotesKey,
  notesKeyFromAccountKey,
  openExchangeKeyPair,
  openNotes,
  openPreviousKey,
  recordKeyFromVaultKey,
  sealNotes,
  sharedWrappingKeyFromAccountKey,
  toExchangePublicKey,
  unwrapSecret,
  type VaultKey,
  wrapSecret,
} from '@torisetsu/crypto';
import { type HouseholdKeys, newerSeen, type OpenedVault } from '../../vault/index.ts';
import { isSameKey, type NotedOnDevice, settledMembers, toDevice } from './noted.ts';
import {
  chainOf,
  distributorOf,
  followHandovers,
  isMovedBack,
  membersTold,
  type OwnerChain,
  type Owners,
  type Reader,
  returnedOwner,
  toOwners,
  withReturned,
} from './owners.ts';
import {
  type HouseholdApi,
  HouseholdError,
  type Rewrap,
  type StoredHousehold,
  type StoredKeyPair,
} from './ports.ts';

/** AK から導いた、本人の鍵。どの保管庫でも同じもの */
export interface OwnKeys {
  readonly accountId: string;
  readonly exchange: ExchangeKeyPair;
  /** 鍵の組の、サーバーに置く形。まだ置いていなければ、次に送る要求に付けて置く */
  readonly stored: StoredKeyPair;
  readonly notesKey: NotesKey;
  /** 共有の VK を包む鍵 */
  readonly wrappingKey: Awaited<ReturnType<typeof sharedWrappingKeyFromAccountKey>>;
}

/** `seen` のうち、見たことのある控えの、いちばん新しい代 */
export const NOTES_TERM = 'notes-term';

/** AK で開いた、1 つの保管庫の鍵一式。`vaultKey` は、使い終わったら 0 で埋める */
export interface OpenedKeys {
  readonly keys: HouseholdKeys & { readonly vault: OpenedVault };
  /** 取り出せる VK。人に渡すために包むときだけに使う */
  readonly vaultKey: VaultKey;
  /**
   * たどったオーナー。サーバーを前の時点に戻した後に確かめ直す間は、`keys` のものと違う。`keys` には、
   * 鍵の入れ替えが済むまで、前から覚えているものを残す
   */
  readonly owners: Owners;
  readonly notes: HouseholdNotes;
}

/** 端末の鍵だけでは確かめられない。鍵を開いてもらえば続けられる */
class AccountKeyNeeded extends Error {}

/** @param wrappingKey 鍵を開いていなければ渡さない */
const readerOf = (
  accountId: string,
  exchange: ExchangeKeyPair,
  { id }: Pick<StoredHousehold, 'id'>,
  held: HouseholdKeys | undefined,
  wrappingKey?: OwnKeys['wrappingKey'],
): Reader => ({
  ...{ accountId, exchange, held },
  async keyAt(chain, keyVersion, keyWrap) {
    const known = heldKeys(held?.vault).get(keyVersion);
    if (known) return known;
    if (!keyWrap) throw new HouseholdError('owner-changed');
    const { kind, wrap } = keyWrap;
    if (kind === 'shared' && !wrappingKey) throw new AccountKeyNeeded();
    const at = { id, keyVersion };
    const vaultKey = await (kind === 'shared' && wrappingKey
      ? unwrapSecret(wrappingKey, wrapContext(accountId, at), wrap).catch(unverified)
      : unwrapMember(accountId, at, wrap, chain, exchange));
    try {
      return await importVaultKey(vaultKey);
    } finally {
      vaultKey.fill(0);
    }
  },
});

/** 本人の鍵を開く。鍵の組がまだなければ作る */
export async function openOwnKeys(
  api: Pick<HouseholdApi, 'keyPair'>,
  accountId: string,
  accountKey: AccountKey,
): Promise<OwnKeys> {
  const [pairKey, notesKey, wrappingKey] = await Promise.all([
    exchangeWrappingKeyFromAccountKey(accountKey),
    notesKeyFromAccountKey(accountKey),
    sharedWrappingKeyFromAccountKey(accountKey),
  ]);
  const own = { accountId, notesKey, wrappingKey };
  const stored = await api.keyPair();
  if (stored) {
    try {
      const publicKey = toExchangePublicKey(stored.publicKey);
      const exchange = await openExchangeKeyPair(pairKey, accountId, publicKey, stored.wrap);
      return { ...own, exchange, stored };
    } catch (error) {
      return unverified(error);
    }
  }
  const { keyPair, wrapped } = await createExchangeKeyPair(pairKey, accountId);
  return { ...own, exchange: keyPair, stored: { publicKey: keyPair.publicKey, wrap: wrapped } };
}

/**
 * AK で、保管庫の鍵を開く。オーナーは、サーバーの答えではなく、自分の控えから決める。
 * 届いた包みがその人からのものでなければ、開けない
 * @param before この端末に前からあるもの
 */
export async function openWithOwnKeys(
  own: OwnKeys,
  found: StoredHousehold,
  before: HouseholdKeys | undefined,
): Promise<OpenedKeys> {
  const { accountId, exchange, notesKey, wrappingKey } = own;
  const returned = returnedOwner(found, before);
  /** 自分がオーナーとして確かめ直すところ。鍵の版は、戻っていてよい */
  const checks = found.needsCheck && isMovedBack(found, before) && found.managerId === accountId;
  /** 確かめ直すのが、オーナーに戻った自分。確かめ直さずに戻ったと言われたときは、自分でも聞く */
  const isBack = checks && returned?.account === accountId && returned.term === found.term;
  if (!checks) requireNoOlderKey(found, before);
  if (!isBack) requireNoOlderOwner(found, before);
  /**
   * この端末に覚えたオーナー。戻したと言われても、ここから外れない。戻したかどうかは、サーバーが偽れる。
   * 確かめ直す間だけ、戻った自分から数える。端末には、鍵の入れ替えが済むまで置かない
   */
  const base =
    before && returned && isBack ? withReturned(before, returned, found.versionFloor) : before;
  const seenNotes = before?.seen?.notes ?? 0;
  // サーバーを前の時点に戻した後、まだ書き直していない控え
  const isOldNotes = found.notes.version < seenNotes;
  const isMine = found.managerId === accountId;
  // オーナーの控えは、鍵を渡す相手を決める。外した人のいる控えに戻してよいのは、確かめ直すときと、
  // 譲り受けて、まだこの代の控えを見ていないとき。譲り受けたときは、控えではなく、伝言の並びを使う
  const mayGoBack =
    found.versionFloor > seenNotes &&
    (found.needsCheck || !isMine || (before?.seen?.[NOTES_TERM] ?? 0) < found.term);
  if (isOldNotes && !mayGoBack) throw new HouseholdError('key-went-back');
  const { id, keyWrap } = found;
  const context = { vault: id, account: accountId, version: found.notes.version };
  const stored = await openNotes(notesKey, context, found.notes.content).catch(unverified);
  // 控えがこの端末より遅れていれば、この端末に覚えたオーナーから始める。控えの代からたどると、
  // もう受け取った交代を飛ばして、前のオーナーの作った別の伝言を受け取ってしまう
  const isBehind =
    isBack || isOldNotes || (stored.managers.at(-1)?.term ?? 0) < (base?.manager.term ?? 0);
  const known = base?.vault && isBehind ? chainOf(base) : stored.managers;
  const reader = readerOf(accountId, exchange, found, base, wrappingKey);
  const chain = await followHandovers(reader, found, known);
  const manager = requireSameOwner(found, chain);
  if (base?.vault) requireKnownOwner(chain, base.manager);
  if (!keyWrap) throw new HouseholdError('key-missing');
  const isManager = manager.account === accountId;
  // 譲り受けて、まだ控えに書いていない
  const isTold = isMine && isManager && stored.managers.at(-1)?.term !== manager.term;
  if (isOldNotes && isMine && !found.needsCheck && !isTold) {
    throw new HouseholdError('key-went-back');
  }
  // サーバーを本当に前の時点に戻したなら、控えも一緒に戻る。もう譲ったと控えにあれば、戻っていない
  if (isMine && (stored.managers.at(-1)?.term ?? 0) > manager.term) {
    throw new HouseholdError('key-went-back');
  }
  // 控えを書くまで、鍵は入れ替えられない。断られた前の伝言を、入れ替えた後に出し直されても使わない
  const told = found.handoverMessages.find(({ term }) => term === manager.term);
  if (isTold && told?.keyVersion !== found.keyVersion) throw new HouseholdError('owner-changed');
  const listed = isTold ? await membersTold(reader, found, chain) : stored.members;
  const noted = listed && withVanished(found, listed, before);
  const vaultKey = await (keyWrap.kind === 'shared'
    ? unwrapSecret(wrappingKey, wrapContext(accountId, found), keyWrap.wrap).catch(unverified)
    : unwrapMember(accountId, found, keyWrap.wrap, chain, exchange));
  try {
    const seen = newerSeen(before?.seen, {
      notes: found.notes.version,
      [NOTES_TERM]: stored.managers.at(-1)?.term ?? 0,
    });
    const members =
      noted && (isTold || !isOldNotes) ? toDevice(settledMembers(found, noted)) : undefined;
    const owners = toOwners(chain, base?.ownerFloor);
    const kept = before && isBack ? toOwners(chainOf(before), before.ownerFloor) : owners;
    const keys = await withVaultKey(found, vaultKey, { before, exchange, owners: kept });
    return {
      keys: { ...keys, ...(seen && { seen }), ...members },
      vaultKey,
      owners,
      notes: { managers: chain, ...(isManager && noted && { members: noted }) },
    };
  } catch (error) {
    vaultKey.fill(0);
    throw error;
  }
}

/**
 * 名前で招いて、入ったのをこの端末で見たのに、もういない人から「招待中」を外す。断った人と同じに除くと、
 * いなくなったことに気づけない
 */
const withVanished = (
  { members, directInvites }: StoredHousehold,
  noted: readonly NotedMember[],
  before: HouseholdKeys | undefined,
): readonly NotedMember[] =>
  noted.map((one) => {
    const { isInvited, ...member } = one;
    const { account } = member;
    const isHere = [...members, ...directInvites].some(({ accountId }) => accountId === account);
    const wasHere =
      before?.members?.includes(account) && before.guests?.includes(account) === false;
    return isInvited && !isHere && wasHere ? member : one;
  });

/**
 * オーナーから届いた包みを、この端末にある鍵だけで開く。聞かずに済む
 * @returns 新しく開くものがなければ、`before` のまま。AK が要るなら null
 */
export async function openOnDevice(
  accountId: string,
  found: StoredHousehold,
  held: HouseholdKeys | undefined,
): Promise<HouseholdKeys | null> {
  let before = held;
  if (held) {
    requireNoOlderKey(found, held);
    requireNoOlderOwner(found, held);
    const followed = await withFollowed(accountId, found, held).catch((error: unknown) => {
      if (error instanceof AccountKeyNeeded) return null;
      throw error;
    });
    if (!followed) return null;
    before = followed;
    if (before.vault?.keyVersion === found.keyVersion) {
      return withPrevious(found, before, before.vault);
    }
  }
  const { keyWrap } = found;
  if (!keyWrap) throw new HouseholdError('key-missing');
  if (!before || keyWrap.kind === 'shared') return null;
  const { exchange } = before;
  const vaultKey = await unwrapMember(accountId, found, keyWrap.wrap, chainOf(before), exchange);
  try {
    return await withVaultKey(found, vaultKey, { before, exchange, owners: before });
  } finally {
    vaultKey.fill(0);
  }
}

/** 譲る伝言と引き継ぎの伝言をたどって、新しいオーナーを覚える。替わっていなければ、`held` のまま */
async function withFollowed(
  accountId: string,
  found: StoredHousehold,
  held: HouseholdKeys,
): Promise<HouseholdKeys> {
  const { exchange, ownerFloor } = held;
  const before = chainOf(held);
  const reader = readerOf(accountId, exchange, found, held);
  const chain = await followHandovers(reader, found, before);
  const manager = requireSameOwner(found, chain);
  if (chain === before) return held;
  const followed = { ...held, ...toOwners(chain, ownerFloor) };
  if (manager.account !== accountId) return followed;
  const members = await membersTold(reader, found, chain);
  return { ...followed, ...toDevice(members) };
}

/** 前に開けなかった前の版の鍵があれば、もう一度たどる */
async function withPrevious(
  found: StoredHousehold,
  before: HouseholdKeys,
  { id, keyVersion, key }: OpenedVault,
): Promise<HouseholdKeys> {
  const held = heldKeys(before.vault);
  if (found.previousKeys.every(({ previousVersion }) => held.has(previousVersion))) return before;
  const opened = await openPrevious(found, key, held);
  if ([...opened.keys()].every((version) => held.has(version))) return before;
  return { ...before, vault: vaultOf(id, new Map([...opened, ...held]), { keyVersion, key }) };
}

/** 包みがオーナーから届いたままか、控えの代が古い */
export const needsRewrap = ({ keyWrap, notes, term }: StoredHousehold): boolean =>
  keyWrap?.kind === 'member' || notes.term < term;

/** 控えに残すオーナーの数。控えの大きさには限りがある。包み直した後は、古い代の人の包みは残っていない */
const MAX_NOTED_OWNERS = 8;

/** 自分の鍵で包み直し、控えも書き直す要求 */
export async function newRewrap(
  { accountId, notesKey, wrappingKey }: OwnKeys,
  found: StoredHousehold,
  { vaultKey, notes }: OpenedKeys,
): Promise<Rewrap> {
  const { id: vault, keyVersion, term } = found;
  const version = nextVersion(found, found.notes.version);
  const context = { vault, account: accountId, version };
  const managers = notes.managers.slice(-MAX_NOTED_OWNERS);
  return {
    keyVersion,
    keyWrap: await wrapSecret(wrappingKey, wrapContext(accountId, found), vaultKey),
    notes: { version, term, content: await sealNotes(notesKey, context, { ...notes, managers }) },
  };
}

/** 次に書く版 */
export const nextVersion = (
  { versionFloor }: Pick<StoredHousehold, 'versionFloor'>,
  version: number,
): number => Math.max(version, versionFloor) + 1;

export const wrapContext = (
  account: string,
  { id, keyVersion }: Pick<StoredHousehold, 'id' | 'keyVersion'>,
) => ({ account, target: id, version: keyVersion });

export const isSameManager = (a: NotedManager, b: NotedManager): boolean =>
  a.account === b.account && a.term === b.term && isSameKey(a, b);

/** サーバーが前の版の鍵を配り直しても、戻らない */
function requireNoOlderKey(found: StoredHousehold, before: HouseholdKeys | undefined): void {
  if (before?.vault && found.keyVersion < before.vault.keyVersion) {
    throw new HouseholdError('key-went-back');
  }
}

/** 見たことのある代より前に戻らない。サーバーを前の時点に戻したのなら、本人に確かめてもらう */
function requireNoOlderOwner(found: StoredHousehold, before: HouseholdKeys | undefined): void {
  if (!before) return;
  if (returnedOwner(found, before)) throw new HouseholdError('owner-returned');
  // オーナーがいなければ、新しい鍵を配る人もいない。端末の鍵をそのまま使う
  if (before.vault && found.managerId !== null && found.term < before.manager.term) {
    throw new HouseholdError('key-went-back');
  }
}

/** この端末に覚えた代のオーナーを、別の人に替えない。控えから落とした古い代は、比べられない */
function requireKnownOwner(chain: OwnerChain, known: NotedManager): void {
  const [first] = chain;
  if (first && known.term < first.term) return;
  if (!chain.some((owner) => isSameManager(owner, known))) {
    throw new HouseholdError('owner-changed');
  }
}

/**
 * サーバーの言うオーナーが、確かめた人と違えば止める。
 * オーナーのアカウントが消えただけなら、鍵は変わらないので、そのまま使う
 * @returns いまのオーナー
 */
function requireSameOwner({ managerId, term }: StoredHousehold, chain: OwnerChain): NotedManager {
  const manager = chain.at(-1);
  if (!manager) throw new HouseholdError('unverified');
  // オーナーがいなければ、代が戻っていることもある。戻ってよいかは `requireNoOlderOwner` で確かめてある
  const isSame =
    managerId === null
      ? term <= manager.term
      : term === manager.term && managerId === manager.account;
  if (!isSame) throw new HouseholdError('owner-changed');
  return manager;
}

async function unwrapMember(
  accountId: string,
  found: Pick<StoredHousehold, 'id' | 'keyVersion'>,
  wrap: NonNullable<StoredHousehold['keyWrap']>['wrap'],
  chain: OwnerChain,
  exchange: ExchangeKeyPair,
): Promise<VaultKey> {
  const owner = distributorOf(chain, found.keyVersion);
  if (!owner) throw new HouseholdError('unverified');
  try {
    const key = await memberKeyFrom(owner.publicKey, exchange);
    return await unwrapSecret(key, wrapContext(accountId, found), wrap);
  } catch (error) {
    return unverified(error);
  }
}

const notedBefore = ({ members, memberNames, guests }: NotedOnDevice = {}): NotedOnDevice => ({
  ...(members && { members }),
  ...(memberNames && { memberNames }),
  ...(guests && { guests }),
});

async function withVaultKey(
  found: StoredHousehold,
  vaultKey: VaultKey,
  {
    before,
    exchange,
    owners: { manager, former, ownerFloor },
  }: {
    readonly before: HouseholdKeys | undefined;
    readonly exchange: ExchangeKeyPair;
    readonly owners: Owners;
  },
): Promise<OpenedKeys['keys']> {
  const { id, keyVersion } = found;
  const marks = {
    ...(former && { former }),
    ...(ownerFloor !== undefined && { ownerFloor }),
    ...(before?.seenAt !== undefined && { seenAt: before.seenAt }),
    ...(before?.seen && { seen: before.seen }),
    ...notedBefore(before),
  };
  const held = heldKeys(before?.vault);
  const key = held.get(keyVersion) ?? (await importVaultKey(vaultKey));
  const keys = new Map([...(await openPrevious(found, key, held)), ...held, [keyVersion, key]]);
  return { id, vault: vaultOf(id, keys, { keyVersion, key }), exchange, manager, ...marks };
}

/** 前の版の鍵も、いまの鍵も、版ごとに */
const heldKeys = (vault: OpenedVault | null | undefined): Map<number, CryptoKey> =>
  new Map(
    vault
      ? [...(vault.previous ?? []), vault].map((held) => [held.keyVersion, held.key] as const)
      : [],
  );

/** いちばん新しい版の鍵で書き、ほかの版の記録も開ける保管庫。前の版の鍵は、送信待ちが残っているかもしれないので捨てない */
export function vaultOf(
  id: string,
  keys: ReadonlyMap<number, CryptoKey>,
  known: { readonly keyVersion: number; readonly key: CryptoKey },
): OpenedVault {
  const [newest = known, ...previous] = [...keys]
    .map(([keyVersion, key]) => ({ keyVersion, key }))
    .sort((a, b) => b.keyVersion - a.keyVersion);
  return { id, ...newest, ...(previous.length > 0 && { previous }) };
}

/** その版の鍵で書くための保管庫。持っていなければ null */
export function vaultAt(vault: OpenedVault, keyVersion: number): OpenedVault | null {
  const key = heldKeys(vault).get(keyVersion);
  return key ? { id: vault.id, keyVersion, key } : null;
}

/** 前の版の鍵を、新しいほうから順にたどって開く。開けないものがあれば、そこでやめ、その版の記録だけが読めない */
async function openPrevious(
  { id: vault, keyVersion, previousKeys }: StoredHousehold,
  key: CryptoKey,
  held: ReadonlyMap<number, CryptoKey>,
): Promise<ReadonlyMap<number, CryptoKey>> {
  const found = new Map<number, CryptoKey>();
  let current = { keyVersion, key };
  for (;;) {
    const link = previousKeys.find((sealed) => sealed.keyVersion === current.keyVersion);
    if (!link || link.previousVersion >= current.keyVersion) return found;
    const { previousVersion } = link;
    let next = held.get(previousVersion);
    if (!next) {
      const context = { vault, keyVersion: current.keyVersion, previousVersion };
      try {
        const secret = await openPreviousKey(
          await recordKeyFromVaultKey(current.key),
          context,
          link.key,
        );
        next = await importVaultKey(secret);
        secret.fill(0);
      } catch {
        return found;
      }
    }
    found.set(previousVersion, next);
    current = { keyVersion: previousVersion, key: next };
  }
}

/** 開けなかったものを、そのまま使わない。サーバーに聞けなかっただけなら、その理由のまま */
function unverified(error: unknown): never {
  throw error instanceof CryptoError ? new HouseholdError('unverified') : error;
}
