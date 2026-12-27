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
  sealNotes,
  sharedWrappingKeyFromAccountKey,
  toExchangePublicKey,
  unwrapSecret,
  type VaultKey,
  wrapSecret,
} from '@torisetsu/crypto';
import { type HouseholdKeys, newerSeen, type OpenedVault } from '../../vault/index.ts';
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
  requireNoOlder(found, before);
  if (found.notes.version < (before?.seen?.notes ?? 0)) throw new HouseholdError('key-went-back');
  const { accountId, exchange, notesKey } = own;
  const { id, keyWrap } = found;
  const context = { vault: id, account: accountId, version: found.notes.version };
  const notes = await openNotes(notesKey, context, found.notes.content).catch(unverified);
  const manager = notes.managers.at(-1);
  if (!manager) throw new HouseholdError('unverified');
  requireSameOwner(found, manager);
  if (!keyWrap) throw new HouseholdError('key-missing');
  const vaultKey = await (keyWrap.kind === 'shared'
    ? unwrapSecret(own.wrappingKey, wrapContext(accountId, found), keyWrap.wrap).catch(unverified)
    : unwrapMember(accountId, found, keyWrap.wrap, manager, exchange));
  try {
    const seen = newerSeen(before?.seen, { notes: found.notes.version });
    const keys = await withVaultKey(found, vaultKey, { before, exchange, manager });
    return { keys: { ...keys, ...(seen && { seen }) }, vaultKey, notes };
  } catch (error) {
    vaultKey.fill(0);
    throw error;
  }
}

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
    if (before.vault?.keyVersion === found.keyVersion) return before;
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
  const version = found.notes.version + 1;
  return {
    keyVersion,
    keyWrap: await wrapSecret(wrappingKey, wrapContext(accountId, found), vaultKey),
    notes: {
      ...{ version, term },
      content: await sealNotes(notesKey, { vault, account: accountId, version }, notes),
    },
  };
}

export const wrapContext = (
  account: string,
  { id, keyVersion }: Pick<StoredHousehold, 'id' | 'keyVersion'>,
) => ({ account, target: id, version: keyVersion });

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
  { id, keyVersion }: StoredHousehold,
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
  const held = before?.vault;
  const marks = {
    ...(before?.seenAt !== undefined && { seenAt: before.seenAt }),
    ...(before?.seen && { seen: before.seen }),
  };
  if (held?.keyVersion === keyVersion) return { id, vault: held, exchange, manager, ...marks };
  const key = await importVaultKey(vaultKey);
  // 前の版で暗号化した送信待ちが残っていることがあるので、前の鍵も持っておく
  const previous = held
    ? [{ keyVersion: held.keyVersion, key: held.key }, ...(held.previous ?? [])]
    : [];
  const vault = { id, keyVersion, key, ...(previous.length > 0 && { previous }) };
  return { id, vault, exchange, manager, ...marks };
}

/** 開けなかったものを、そのまま使わない。サーバーに聞けなかっただけなら、その理由のまま */
function unverified(error: unknown): never {
  throw error instanceof CryptoError ? new HouseholdError('unverified') : error;
}
