import { decryptRecord, encryptRecord, type RecordContext } from '@torisetsu/crypto';
import type { Preferences, SealedChoice, SealedProfile } from './ports.ts';
import type { RecordVault } from './records.ts';

/** 共有の保管庫を見られる人 */
export interface VaultPerson {
  readonly accountId: string;
  /** 開けなければ null */
  readonly name: string | null;
  readonly isOwner: boolean;
  readonly canChange: boolean;
  readonly isSelf: boolean;
  readonly joinedAt: number;
}

/** 共有の保管庫について、最後に分かったこと。名前は household が開き、app/ が渡す */
export interface VaultProfile {
  /** 足す・直す・消すができる */
  readonly canChange: boolean;
  /** 自分がオーナー */
  readonly isOwned: boolean;
  /** 開けなければ null */
  readonly name: string | null;
  /** 参加した順 */
  readonly people: readonly VaultPerson[];
}

const FORMAT = 1;

/** つながっていないときも、名前とできることを出せるように端末に置く。名前があるので、暗号化する */
export async function sealProfile(
  vault: RecordVault,
  { canChange, isOwned, name, people }: VaultProfile,
): Promise<SealedProfile> {
  const text = JSON.stringify({ format: FORMAT, canChange, isOwned, name, people });
  return seal(vault, 'vault-profile', text);
}

/** @returns 開けないか、知らない形なら null。つながったときに、また聞く */
export async function openProfile(
  vault: RecordVault,
  { keyVersion, content }: SealedProfile,
): Promise<VaultProfile | null> {
  const found = await open<VaultProfile>(vault, 'vault-profile', { keyVersion, content });
  if (!found) return null;
  const { canChange, isOwned, name, people } = found;
  return { canChange, isOwned, name, people };
}

/** 資産の「だれの分」と、しぼる条件。人や口座の名前が入るので、暗号化する */
type Choices = Pick<Preferences, 'holders' | 'assetFilter'>;
const CHOICE_TYPES = {
  holders: 'asset-holders',
  assetFilter: 'asset-filter',
} as const satisfies Record<keyof Choices, string>;

export async function sealChoice<Name extends keyof Choices>(
  vault: RecordVault,
  name: Name,
  chosen: Choices[Name],
): Promise<SealedChoice> {
  const text = JSON.stringify({ format: FORMAT, [name]: chosen });
  return { vaultId: vault.id, ...(await seal(vault, CHOICE_TYPES[name], text)) };
}

/** @returns 開けないか、知らない形なら null */
export async function openChoice<Name extends keyof Choices>(
  vaults: readonly RecordVault[],
  name: Name,
  { vaultId, ...sealed }: SealedChoice,
): Promise<Choices[Name] | null> {
  const vault = vaults.find(({ id }) => id === vaultId);
  const found = vault && (await open<Pick<Choices, Name>>(vault, CHOICE_TYPES[name], sealed));
  return found?.[name] ?? null;
}

type Sealed = SealedProfile;
type Type = 'vault-profile' | (typeof CHOICE_TYPES)[keyof Choices];

async function seal(vault: RecordVault, type: Type, text: string): Promise<Sealed> {
  const { key, keyVersion } = vault;
  const context = contextOf(vault, type, keyVersion);
  return { keyVersion, content: await encryptRecord(key, context, new TextEncoder().encode(text)) };
}

async function open<T>(
  vault: RecordVault,
  type: Type,
  { keyVersion, content }: Sealed,
): Promise<T | null> {
  const key = vault.keys.get(keyVersion);
  if (!key) return null;
  try {
    const plaintext = await decryptRecord(key, contextOf(vault, type, keyVersion), content);
    const found = JSON.parse(new TextDecoder().decode(plaintext)) as T & {
      readonly format: number;
    };
    // 書いたのはこの端末だけなので、版が同じなら、形も同じ
    return found.format === FORMAT ? found : null;
  } catch {
    return null;
  }
}

/** 端末の中だけのもの。サーバーが返すものと取り違えないように、種類を分ける */
const contextOf = ({ id }: RecordVault, type: Type, keyVersion: number): RecordContext => ({
  vault: id,
  keyVersion,
  type,
  id,
  version: 1,
});
