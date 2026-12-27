import { type Bytes, utf8 } from './bytes.ts';
import {
  type AccountKey,
  type AgentToken,
  type AuthKey,
  importAesKey,
  KEY_LENGTH,
  type PrfOutput,
  type RecoveryKey,
} from './secrets.ts';
import type { WrapKind, WrappingKey } from './wrap.ts';

/** 導出の用途の一覧。値を変えると、いまある包み・authKey・記録がすべて使えなくなる */
const INFO = {
  passkey: 'torisetsu/v1/prf-output/wrap-account-key',
  recovery: 'torisetsu/v1/recovery-key/wrap-account-key',
  vault: 'torisetsu/v1/account-key/wrap-vault-key',
  agent: 'torisetsu/v1/agent-token/wrap-vault-key',
  auth: 'torisetsu/v1/account-key/auth-key',
  record: 'torisetsu/v1/vault-key/record',
  lookup: 'torisetsu/v1/agent-token/lookup',
} as const satisfies Record<WrapKind | 'auth' | 'record' | 'lookup', string>;

/**
 * パスキーの PRF に渡す入力。名前なしのログインではどのパスキーか先に分からないので、全員で同じ。
 * 変えると、いまあるパスキーの包みがすべて開けなくなる。
 */
export function passkeyPrfInput(): Bytes {
  return utf8('torisetsu/v1/passkey-prf');
}

/** パスキーの PRF の出力から、AK を包む鍵を導く */
export function wrappingKeyFromPrf(prfOutput: PrfOutput): Promise<WrappingKey<'passkey'>> {
  return deriveWrappingKey('passkey', prfOutput);
}

/** 復旧キーから、AK を包む鍵を導く */
export function wrappingKeyFromRecoveryKey(
  recoveryKey: RecoveryKey,
): Promise<WrappingKey<'recovery'>> {
  return deriveWrappingKey('recovery', recoveryKey);
}

/** AK から、VK を包む鍵 (設計の wrapKey) を導く */
export function wrappingKeyFromAccountKey(accountKey: AccountKey): Promise<WrappingKey<'vault'>> {
  return deriveWrappingKey('vault', accountKey);
}

/** エージェントのトークンから、VK を包む鍵を導く */
export function wrappingKeyFromAgentToken(token: AgentToken): Promise<WrappingKey<'agent'>> {
  return deriveWrappingKey('agent', token);
}

/** エージェントのトークンから、サーバーがどのトークンかを探すための値を導く。ここからトークンには戻せない */
export function deriveAgentTokenLookup(token: AgentToken): Promise<Bytes> {
  return derive('lookup', token);
}

/** AK から、サーバーに示す証しを導く */
export async function deriveAuthKey(accountKey: AccountKey): Promise<AuthKey> {
  return (await derive('auth', accountKey)) as AuthKey;
}

/** 端末に置いた VK は取り出せないので、CryptoKey のまま導く。VK から導くのはこの 1 つだけ */
export function deriveRecordAesKey(vaultKey: CryptoKey): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(INFO.record) },
    vaultKey,
    { name: 'AES-GCM', length: KEY_LENGTH * 8 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function deriveWrappingKey<Kind extends WrapKind>(
  kind: Kind,
  secret: Bytes,
): Promise<WrappingKey<Kind>> {
  const bytes = await derive(kind, secret);
  try {
    return { kind, key: await importAesKey(bytes) };
  } finally {
    bytes.fill(0);
  }
}

// 元になる値はどれも一様な乱数なので、salt は使わない
function derive(purpose: WrapKind | 'auth' | 'lookup', secret: Bytes): Promise<Bytes> {
  return hkdfSha256(secret, new Uint8Array(0), utf8(INFO[purpose]), KEY_LENGTH);
}

export async function hkdfSha256(
  secret: Bytes,
  salt: Bytes,
  info: Bytes,
  length: number,
): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8),
  );
}
