import { type Bytes, encodeFields, utf8 } from './bytes.ts';
import type { ExchangePublicKey } from './exchange.ts';
import type { DirectInviteKey } from './direct-invite.ts';
import type { HandoverKey } from './handover.ts';
import type { InviteKey } from './invite.ts';
import type { NotesKey } from './notes.ts';
import type { RosterSealKey } from './roster.ts';
import {
  type AccountKey,
  type AgentToken,
  type AuthKey,
  importAesKey,
  type InviteSecret,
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
  priceSheetId: 'torisetsu/v1/vault-key/price-sheet-id',
  lookup: 'torisetsu/v1/agent-token/lookup',
  exchange: 'torisetsu/v1/account-key/wrap-exchange-key',
  notes: 'torisetsu/v1/account-key/notes',
  member: 'torisetsu/v1/exchange/wrap-vault-key',
  handover: 'torisetsu/v1/exchange/handover',
  shared: 'torisetsu/v1/account-key/wrap-shared-vault-key',
  directInvite: 'torisetsu/v1/exchange/direct-invite',
  rosterSeal: 'torisetsu/v1/exchange/roster-seal',
  invite: 'torisetsu/v1/invite-secret/invite',
  inviteLookup: 'torisetsu/v1/invite-secret/lookup',
} as const satisfies Record<WrapKind, string> & Record<string, string>;

type Purpose = keyof typeof INFO;
/** 2 人だけの鍵から導くもの。必ず、2 人の公開鍵と一緒に導く */
type PairPurpose = 'member' | 'handover' | 'directInvite' | 'rosterSeal';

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

/** AK から、本人の鍵の組の秘密鍵を包む鍵を導く */
export function exchangeWrappingKeyFromAccountKey(
  accountKey: AccountKey,
): Promise<WrappingKey<'exchange'>> {
  return deriveWrappingKey('exchange', accountKey);
}

/** AK から、共有の VK を包み直す鍵を導く。自分だけの保管庫の VK を包む鍵とは別のもの */
export function sharedWrappingKeyFromAccountKey(
  accountKey: AccountKey,
): Promise<WrappingKey<'shared'>> {
  return deriveWrappingKey('shared', accountKey);
}

/** AK から、控えの鍵を導く */
export async function notesKeyFromAccountKey(accountKey: AccountKey): Promise<NotesKey> {
  return { kind: 'notes', key: await deriveAesKey('notes', accountKey) };
}

/** 招待の秘密から、招待と申し込みの中身を暗号化する鍵を導く */
export async function inviteKeyFromSecret(secret: InviteSecret): Promise<InviteKey> {
  return { kind: 'invite', key: await deriveAesKey('invite', secret) };
}

/** 招待の秘密から、サーバーがどの招待かを探すための値を導く。ここから秘密には戻せない */
export function deriveInviteLookup(secret: InviteSecret): Promise<Bytes> {
  return derive('inviteLookup', secret);
}

/** 鍵を送る人と受け取る人。向きを入れ替えると、別の鍵になる */
export interface ExchangeDirection {
  readonly sender: ExchangePublicKey;
  readonly recipient: ExchangePublicKey;
}

/** ECDH で得た値から、共有の VK を包む鍵を導く */
export async function memberKeyFromShared(
  shared: Bytes,
  direction: ExchangeDirection,
): Promise<WrappingKey<'member'>> {
  return { kind: 'member', key: await deriveSharedKey('member', shared, direction) };
}

/** ECDH で得た値から、引き継ぎの伝言を暗号化する鍵を導く */
export async function handoverKeyFromShared(
  shared: Bytes,
  direction: ExchangeDirection,
): Promise<HandoverKey> {
  return { kind: 'handover', key: await deriveSharedKey('handover', shared, direction) };
}

/** ECDH で得た値から、名前の招待の中身を暗号化する鍵を導く */
export async function directInviteKeyFromShared(
  shared: Bytes,
  direction: ExchangeDirection,
): Promise<DirectInviteKey> {
  return { kind: 'direct-invite', key: await deriveSharedKey('directInvite', shared, direction) };
}

/** ECDH で得た値から、名簿の印を暗号化する鍵を導く */
export async function rosterSealKeyFromShared(
  shared: Bytes,
  direction: ExchangeDirection,
): Promise<RosterSealKey> {
  return { kind: 'roster-seal', key: await deriveSharedKey('rosterSeal', shared, direction) };
}

/** 端末に置いた VK は取り出せないので、CryptoKey のまま導く。VK から導くのは、これと `derivePriceSheetIdKey` だけ */
export function deriveRecordAesKey(vaultKey: CryptoKey): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(INFO.record) },
    vaultKey,
    { name: 'AES-GCM', length: KEY_LENGTH * 8 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** 値段の記録の ID を作る鍵 (docs/assets.md の「値段の記録」) */
export function derivePriceSheetIdKey(vaultKey: CryptoKey): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(INFO.priceSheetId) },
    vaultKey,
    { name: 'HMAC', hash: 'SHA-256', length: KEY_LENGTH * 8 },
    false,
    ['sign'],
  );
}

async function deriveWrappingKey<Kind extends Exclude<WrapKind, PairPurpose>>(
  kind: Kind,
  secret: Bytes,
): Promise<WrappingKey<Kind>> {
  return { kind, key: await deriveAesKey(kind, secret) };
}

function deriveAesKey(purpose: Exclude<Purpose, PairPurpose>, secret: Bytes): Promise<CryptoKey> {
  return importAndErase(derive(purpose, secret));
}

// ECDH で得た値は一様ではないが、HKDF が一様にする
function deriveSharedKey(
  purpose: PairPurpose,
  shared: Bytes,
  { sender, recipient }: ExchangeDirection,
): Promise<CryptoKey> {
  const info = encodeFields(utf8(INFO[purpose]), sender, recipient);
  return importAndErase(hkdfSha256(shared, new Uint8Array(0), info, KEY_LENGTH));
}

async function importAndErase(derived: Promise<Bytes>): Promise<CryptoKey> {
  const bytes = await derived;
  try {
    return await importAesKey(bytes);
  } finally {
    bytes.fill(0);
  }
}

// 元になる値はどれも一様な乱数なので、salt は使わない
function derive(purpose: Exclude<Purpose, PairPurpose>, secret: Bytes): Promise<Bytes> {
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
