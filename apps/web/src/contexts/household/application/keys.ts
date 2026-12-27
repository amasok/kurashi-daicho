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
import { settledMembers } from './noted.ts';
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

/** AK で開いた、1 つの保管庫の鍵一式。`vaultKey` は、使い終わったら 0 で埋める */
export interface OpenedKeys {
  readonly keys: HouseholdKeys & { readonly vault: OpenedVault };
  /** 取り出せる VK。人に渡すために包むときだけに使う */
  readonly vaultKey: VaultKey;
  readonly notes: HouseholdNotes;
}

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
  const { accountId, exchange, notesKey } = own;
  const checks = found.needsCheck && isMovedBack(found, before);
  if (!checks || found.managerId !== accountId) requireNoOlder(found, before);
  const seenNotes = before?.seen?.notes ?? 0;
  // サーバーを前の時点に戻した後、まだ書き直していない控え
  const isOldNotes = found.notes.version < seenNotes;
  if (isOldNotes && found.versionFloor <= seenNotes) throw new HouseholdError('key-went-back');
  const { id, keyWrap } = found;
  const context = { vault: id, account: accountId, version: found.notes.version };
  const notes = await openNotes(notesKey, context, found.notes.content).catch(unverified);
  const noted = notes.managers.at(-1);
  if (!noted) throw new HouseholdError('unverified');
  // 古い控えより、この端末に覚えたオーナーを使う
  const manager = isOldNotes && !checks && before ? before.manager : noted;
  requireSameOwner(found, manager);
  if (!keyWrap) throw new HouseholdError('key-missing');
  const vaultKey = await (keyWrap.kind === 'shared'
    ? unwrapSecret(own.wrappingKey, wrapContext(accountId, found), keyWrap.wrap).catch(unverified)
    : unwrapMember(accountId, found, keyWrap.wrap, manager, exchange));
  try {
    const seen = newerSeen(before?.seen, { notes: found.notes.version });
    const members =
      manager.account === accountId && !isOldNotes
        ? settledMembers(found, notes.members ?? []).map(({ account }) => account)
        : before?.members;
    const keys = await withVaultKey(found, vaultKey, { before, exchange, manager });
    return {
      keys: { ...keys, ...(seen && { seen }), ...(members && { members }) },
      vaultKey,
      notes,
    };
  } catch (error) {
    vaultKey.fill(0);
    throw error;
  }
}

/**
 * サーバーを前の時点に戻したので、見たことのある版より前に戻っていてよい。次に書く版は、必ず
 * `versionFloor` を超えるので、見たことのある版と、番号が重ならない
 */
export const isMovedBack = (
  { versionFloor }: Pick<StoredHousehold, 'versionFloor'>,
  before: HouseholdKeys | undefined,
): boolean =>
  versionFloor > Math.max(before?.vault?.keyVersion ?? 0, ...Object.values(before?.seen ?? {}));

/**
 * オーナーから届いた包みを、この端末にある鍵だけで開く。聞かずに済む
 * @returns 新しく開くものがなければ、`before` のまま。AK が要るなら null
 */
export async function openOnDevice(
  accountId: string,
  found: StoredHousehold,
  before: HouseholdKeys | undefined,
): Promise<HouseholdKeys | null> {
  if (before) {
    requireNoOlder(found, before);
    requireSameOwner(found, before.manager);
    if (before.vault?.keyVersion === found.keyVersion) {
      return withPrevious(found, before, before.vault);
    }
  }
  const { keyWrap } = found;
  if (!keyWrap) throw new HouseholdError('key-missing');
  if (!before || keyWrap.kind === 'shared') return null;
  const { exchange, manager } = before;
  const vaultKey = await unwrapMember(accountId, found, keyWrap.wrap, manager, exchange);
  try {
    return await withVaultKey(found, vaultKey, { before, exchange, manager });
  } finally {
    vaultKey.fill(0);
  }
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

/** 自分の鍵で包み直し、控えも書き直す要求 */
export async function newRewrap(
  { accountId, notesKey, wrappingKey }: OwnKeys,
  found: StoredHousehold,
  { vaultKey, notes }: OpenedKeys,
): Promise<Rewrap> {
  const { id: vault, keyVersion, term } = found;
  const version = nextVersion(found, found.notes.version);
  return {
    keyVersion,
    keyWrap: await wrapSecret(wrappingKey, wrapContext(accountId, found), vaultKey),
    notes: {
      ...{ version, term },
      content: await sealNotes(notesKey, { vault, account: accountId, version }, notes),
    },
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
  a.account === b.account &&
  a.term === b.term &&
  a.publicKey.length === b.publicKey.length &&
  a.publicKey.every((byte, at) => byte === b.publicKey[at]);

/** サーバーが前の版の鍵や、前のオーナーの代を配り直しても、戻らない */
function requireNoOlder(found: StoredHousehold, before: HouseholdKeys | undefined): void {
  if (!before?.vault) return;
  if (found.keyVersion < before.vault.keyVersion || found.term < before.manager.term) {
    throw new HouseholdError('key-went-back');
  }
}

/**
 * サーバーの言うオーナーが、確かめた人と違えば止める。譲られたときに、伝言をたどって確かめるのは 5-12。
 * オーナーのアカウントが消えただけなら、鍵は変わらないので、そのまま使う
 */
function requireSameOwner({ managerId, term }: StoredHousehold, manager: NotedManager): void {
  if (term !== manager.term || (managerId !== null && managerId !== manager.account)) {
    throw new HouseholdError('owner-changed');
  }
}

async function unwrapMember(
  accountId: string,
  found: StoredHousehold,
  wrap: NonNullable<StoredHousehold['keyWrap']>['wrap'],
  { publicKey }: NotedManager,
  exchange: ExchangeKeyPair,
): Promise<VaultKey> {
  try {
    const key = await memberKeyFrom(publicKey, exchange);
    return await unwrapSecret(key, wrapContext(accountId, found), wrap);
  } catch (error) {
    return unverified(error);
  }
}

async function withVaultKey(
  found: StoredHousehold,
  vaultKey: VaultKey,
  {
    before,
    exchange,
    manager,
  }: {
    readonly before: HouseholdKeys | undefined;
    readonly exchange: ExchangeKeyPair;
    readonly manager: NotedManager;
  },
): Promise<OpenedKeys['keys']> {
  const { id, keyVersion } = found;
  const marks = {
    ...(before?.seenAt !== undefined && { seenAt: before.seenAt }),
    ...(before?.seen && { seen: before.seen }),
    ...(before?.members && { members: before.members }),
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
