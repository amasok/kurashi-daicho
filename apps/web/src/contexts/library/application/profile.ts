import { decryptRecord, encryptRecord, type RecordContext } from '@torisetsu/crypto';
import type { SealedProfile } from './ports.ts';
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
  const content = await encryptRecord(
    vault.key,
    contextOf(vault, vault.keyVersion),
    new TextEncoder().encode(text),
  );
  return { keyVersion: vault.keyVersion, content };
}

/** @returns 開けないか、知らない形なら null。つながったときに、また聞く */
export async function openProfile(
  vault: RecordVault,
  { keyVersion, content }: SealedProfile,
): Promise<VaultProfile | null> {
  const key = vault.keys.get(keyVersion);
  if (!key) return null;
  try {
    const plaintext = await decryptRecord(key, contextOf(vault, keyVersion), content);
    const found = JSON.parse(new TextDecoder().decode(plaintext)) as VaultProfile & {
      readonly format: number;
    };
    // 書いたのはこの端末だけなので、版が同じなら、形も同じ
    if (found.format !== FORMAT) return null;
    const { canChange, isOwned, name, people } = found;
    return { canChange, isOwned, name, people };
  } catch {
    return null;
  }
}

/** 端末の中だけのもの。サーバーが返すものと取り違えないように、種類を分ける */
const contextOf = ({ id }: RecordVault, keyVersion: number): RecordContext => ({
  vault: id,
  keyVersion,
  type: 'vault-profile',
  id,
  version: 1,
});
