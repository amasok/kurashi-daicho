import { type Bytes, randomBytes } from './bytes.ts';
import { CryptoError } from './error.ts';

export const KEY_LENGTH = 32;

declare const kind: unique symbol;
type Secret<Kind extends string> = Bytes & { readonly [kind]: Kind };

/** 種類の付いた秘密を受け取らない、ただのバイト列 */
export type PlainBytes = Bytes & { readonly [kind]?: never };

/** アカウントの鍵 (AK) */
export type AccountKey = Secret<'account-key'>;
/** 保管庫の鍵 (VK) */
export type VaultKey = Secret<'vault-key'>;
/** パスキーの PRF の出力 */
export type PrfOutput = Secret<'prf-output'>;
/** 復旧キーの乱数の部分 (128 ビット) */
export type RecoveryKey = Secret<'recovery-key'>;
/** 鍵を開ける本人であることの証し */
export type AuthKey = Secret<'auth-key'>;
/** ファイルごとの鍵。記録の中に入れて運ぶ */
export type FileKey = Secret<'file-key'>;
/** エージェントに渡すトークンの、乱数の部分 */
export type AgentToken = Secret<'agent-token'>;
/** 本人の鍵の組の、秘密鍵の値。包むときと開くときだけに使う */
export type ExchangePrivateKey = Secret<'exchange-private-key'>;
/** 招待の秘密。リンクの `#` の後ろに入れる */
export type InviteSecret = Secret<'invite-secret'>;

export function generateAccountKey(): AccountKey {
  return randomBytes(KEY_LENGTH) as AccountKey;
}

export function generateVaultKey(): VaultKey {
  return randomBytes(KEY_LENGTH) as VaultKey;
}

export function generateFileKey(): FileKey {
  return randomBytes(KEY_LENGTH) as FileKey;
}

export function generateAgentToken(): AgentToken {
  return randomBytes(KEY_LENGTH) as AgentToken;
}

export function generateInviteSecret(): InviteSecret {
  return randomBytes(KEY_LENGTH) as InviteSecret;
}

/** WebAuthn の `prf.results.first` を受け取る */
export function toPrfOutput(bytes: PlainBytes): PrfOutput {
  return copyOf32Bytes(bytes) as PrfOutput;
}

/** サーバーが受け取ったバイト列を、authKey として扱う */
export function toAuthKey(bytes: PlainBytes): AuthKey {
  return copyOf32Bytes(bytes) as AuthKey;
}

/** 開いた記録の中のバイト列を、ファイルの鍵として扱う */
export function toFileKey(bytes: PlainBytes): FileKey {
  return copyOf32Bytes(bytes) as FileKey;
}

/**
 * 端末に置く形にする。取り出せず、用途ごとの鍵の導出 (HKDF) だけに使える。
 * VK で中身を直接暗号化しない。1 つの鍵を 2 つの用途に使わないため。
 */
export async function importVaultKey(vaultKey: VaultKey): Promise<CryptoKey> {
  if (vaultKey.length !== KEY_LENGTH) throw new CryptoError('invalid-input');
  return crypto.subtle.importKey('raw', vaultKey, 'HKDF', false, ['deriveKey']);
}

export async function importAesKey(bytes: Bytes): Promise<CryptoKey> {
  // WebCrypto は 16 バイトの鍵も受け取り、AES-128 になってしまう
  if (bytes.length !== KEY_LENGTH) throw new CryptoError('invalid-input');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function copyOf32Bytes(bytes: Bytes): Bytes {
  if (bytes.length !== KEY_LENGTH) throw new CryptoError('invalid-input');
  return new Uint8Array(bytes);
}
