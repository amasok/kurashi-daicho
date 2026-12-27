import {
  type AccountKey,
  createExchangeKeyPair,
  CryptoError,
  deriveAuthKey,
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
  toExchangePublicKey,
  unwrapSecret,
  type VaultKey,
  wrappingKeyFromAccountKey,
  wrapSecret,
} from '@torisetsu/crypto';
import type { HouseholdKeys, OpenedVault } from '../../vault/index.ts';
import {
  type HouseholdApi,
  HouseholdError,
  type StoredHousehold,
  type StoredKeyPair,
} from './ports.ts';

/** AK で開いた、家族の鍵一式。`vaultKey` は、使い終わったら 0 で埋める */
export interface OpenedKeys {
  readonly keys: HouseholdKeys & { readonly vault: OpenedVault };
  /** 取り出せる VK。人に渡すために包むときだけに使う */
  readonly vaultKey: VaultKey;
  readonly notes: HouseholdNotes;
  readonly notesKey: NotesKey;
}

/** 本人の鍵の組を開く。まだなければ作る。作ったものは、次に送る要求に付けて置く */
export async function ownKeyPair(
  api: HouseholdApi,
  accountId: string,
  accountKey: AccountKey,
): Promise<{ readonly exchange: ExchangeKeyPair; readonly stored: StoredKeyPair }> {
  const wrappingKey = await exchangeWrappingKeyFromAccountKey(accountKey);
  const stored = await api.keyPair();
  if (stored) {
    try {
      const publicKey = toExchangePublicKey(stored.publicKey);
      const exchange = await openExchangeKeyPair(wrappingKey, accountId, publicKey, stored.wrap);
      return { exchange, stored };
    } catch (error) {
      return unverified(error);
    }
  }
  const { keyPair, wrapped } = await createExchangeKeyPair(wrappingKey, accountId);
  return { exchange: keyPair, stored: { publicKey: keyPair.publicKey, wrap: wrapped } };
}

/**
 * AK で、家族の鍵を開く。管理者は、サーバーの答えではなく、自分の控えから決める。
 * 届いた包みがその人からのものでなければ、開けない
 * @param before この端末に前からあるもの
 */
export async function openWithAccountKey(
  api: HouseholdApi,
  accountId: string,
  accountKey: AccountKey,
  found: StoredHousehold,
  before: HouseholdKeys | null,
): Promise<OpenedKeys> {
  requireNoOlder(found, before);
  const { exchange } = await ownKeyPair(api, accountId, accountKey);
  const notesKey = await notesKeyFromAccountKey(accountKey);
  const { id, keyWrap } = found;
  const context = { vault: id, account: accountId, version: found.notes.version };
  const notes = await openNotes(notesKey, context, found.notes.content).catch(unverified);
  const manager = notes.managers.at(-1);
  if (!manager) throw new HouseholdError('unverified');
  const vaultKey = await (keyWrap.kind === 'account'
    ? unwrapSecret(
        await wrappingKeyFromAccountKey(accountKey),
        wrapContext(accountId, found),
        keyWrap.wrap,
      ).catch(unverified)
    : unwrapMember(accountId, found, manager, exchange));
  try {
    const keys = await withVaultKey(found, vaultKey, { before, exchange, manager });
    return { keys, vaultKey, notes, notesKey };
  } catch (error) {
    vaultKey.fill(0);
    throw error;
  }
}

/**
 * 管理者から届いた包みを、この端末にある鍵だけで開く。聞かずに済む
 * @returns 新しく開くものがなければ、`before` のまま。AK が要るなら null
 */
export async function openOnDevice(
  accountId: string,
  found: StoredHousehold,
  before: HouseholdKeys | null,
): Promise<HouseholdKeys | null> {
  if (before?.id !== found.id) return null;
  requireNoOlder(found, before);
  if (before.vault?.keyVersion === found.keyVersion) return before;
  if (found.keyWrap.kind === 'account') return null;
  const { exchange, manager } = before;
  const vaultKey = await unwrapMember(accountId, found, manager, exchange);
  try {
    return await withVaultKey(found, vaultKey, { before, exchange, manager });
  } finally {
    vaultKey.fill(0);
  }
}

/** 管理者から届いた包みを、自分の鍵で包み直す */
export async function rewrap(
  api: HouseholdApi,
  accountId: string,
  accountKey: AccountKey,
  vaultKey: VaultKey,
  { id, keyVersion }: Pick<StoredHousehold, 'id' | 'keyVersion'>,
): Promise<void> {
  const authKey = await deriveAuthKey(accountKey);
  try {
    const wrap = await wrapSecret(
      await wrappingKeyFromAccountKey(accountKey),
      wrapContext(accountId, { id, keyVersion }),
      vaultKey,
    );
    await api.rewrap(keyVersion, wrap, authKey);
  } finally {
    authKey.fill(0);
  }
}

export const wrapContext = (
  account: string,
  { id, keyVersion }: Pick<StoredHousehold, 'id' | 'keyVersion'>,
) => ({ account, target: id, version: keyVersion });

/** サーバーが前の版の鍵を配り直しても、戻らない */
function requireNoOlder(found: StoredHousehold, before: HouseholdKeys | null): void {
  if (before?.id === found.id && before.vault && found.keyVersion < before.vault.keyVersion) {
    throw new HouseholdError('key-went-back');
  }
}

async function unwrapMember(
  accountId: string,
  found: StoredHousehold,
  { publicKey }: NotedManager,
  exchange: ExchangeKeyPair,
): Promise<VaultKey> {
  try {
    const key = await memberKeyFrom(publicKey, exchange);
    return await unwrapSecret(key, wrapContext(accountId, found), found.keyWrap.wrap);
  } catch (error) {
    return unverified(error);
  }
}

async function withVaultKey(
  { id, keyVersion }: StoredHousehold,
  vaultKey: VaultKey,
  opened: {
    readonly before: HouseholdKeys | null;
    readonly exchange: ExchangeKeyPair;
    readonly manager: NotedManager;
  },
): Promise<OpenedKeys['keys']> {
  const { exchange, manager } = opened;
  const before = opened.before?.id === id ? opened.before : null;
  const seen = before?.seenAt === undefined ? {} : { seenAt: before.seenAt };
  if (before?.vault?.keyVersion === keyVersion) {
    return { id, vault: before.vault, exchange, manager, ...seen };
  }
  const key = await importVaultKey(vaultKey);
  // 前の版で暗号化した送信待ちが残っていることがあるので、前の鍵も持っておく
  const previous = before?.vault
    ? [
        { keyVersion: before.vault.keyVersion, key: before.vault.key },
        ...(before.vault.previous ?? []),
      ]
    : [];
  const vault = { id, keyVersion, key, ...(previous.length > 0 && { previous }) };
  return { id, vault, exchange, manager, ...seen };
}

/** 開けなかったものを、そのまま使わない。サーバーに聞けなかっただけなら、その理由のまま */
function unverified(error: unknown): never {
  throw error instanceof CryptoError ? new HouseholdError('unverified') : error;
}
