import { encodeBase64Url } from './base64-url.ts';
import { type Bytes, concatBytes, equalInConstantTime } from './bytes.ts';
import {
  directInviteKeyFromShared,
  type ExchangeDirection,
  handoverKeyFromShared,
  memberKeyFromShared,
  rosterSealKeyFromShared,
} from './derive.ts';
import type { DirectInviteKey } from './direct-invite.ts';
import { CryptoError } from './error.ts';
import type { HandoverKey } from './handover.ts';
import type { RosterSealKey } from './roster.ts';
import { type ExchangePrivateKey, KEY_LENGTH } from './secrets.ts';
import { unwrapSecret, type WrapContext, type WrappingKey, wrapSecret } from './wrap.ts';

declare const checked: unique symbol;

/** 本人の鍵の組の公開鍵 (圧縮しない点の 65 バイト)。端末の署名の公開鍵とは別のもの */
export type ExchangePublicKey = Bytes & { readonly [checked]: 'exchange-public-key' };

/** 本人の鍵の組。共有の保管庫の鍵を受け渡しする相手との「2 人だけの鍵」を作る */
export interface ExchangeKeyPair {
  /** 取り出せない ECDH の鍵。このまま IndexedDB に置ける */
  readonly privateKey: CryptoKey;
  readonly publicKey: ExchangePublicKey;
}

export const PUBLIC_KEY_LENGTH = 65;
const UNCOMPRESSED_POINT = 4;
const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
/** 鍵の組は 1 度だけ作り、替えない */
const KEY_PAIR_VERSION = 1;

// PKCS #8 (RFC 5208) と ECPrivateKey (RFC 5915) の、値のほかの決まった部分。
// JWK にしないのは、秘密鍵が、消せない文字列になるため
const PKCS8_BEFORE_PRIVATE_KEY = Uint8Array.of(
  ...[0x30, 0x81, 0x87, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d],
  ...[0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x04, 0x6d, 0x30],
  ...[0x6b, 0x02, 0x01, 0x01, 0x04, 0x20],
);
const PKCS8_BEFORE_PUBLIC_KEY = Uint8Array.of(0xa1, 0x44, 0x03, 0x42, 0x00);

/** 形だけを確かめて写す。曲線の上の点かどうかは、鍵を導くときに WebCrypto が確かめる */
export function toExchangePublicKey(bytes: Bytes): ExchangePublicKey {
  if (bytes.length !== PUBLIC_KEY_LENGTH || bytes[0] !== UNCOMPRESSED_POINT) {
    throw new CryptoError('invalid-input');
  }
  return new Uint8Array(bytes) as ExchangePublicKey;
}

/** 本人の鍵の組を作り、秘密鍵を AK から導いた鍵で包む。秘密鍵の値は、この外に出さない */
export async function createExchangeKeyPair(
  wrappingKey: WrappingKey<'exchange'>,
  account: string,
): Promise<{ readonly keyPair: ExchangeKeyPair; readonly wrapped: Bytes }> {
  const generated = await crypto.subtle.generateKey(CURVE, true, ['deriveBits']);
  // Workers の型では、generateKey の戻り値が絞られていない
  if (!('privateKey' in generated)) throw new CryptoError('invalid-input');
  const publicKey = toExchangePublicKey(await exportBytes('raw', generated.publicKey));
  const secret = await exportPrivateKey(generated.privateKey, publicKey);
  try {
    const wrapped = await wrapSecret(wrappingKey, contextOf(account, publicKey), secret);
    return {
      keyPair: { privateKey: await importPrivateKey(secret, publicKey), publicKey },
      wrapped,
    };
  } finally {
    secret.fill(0);
  }
}

/** サーバーから受け取った公開鍵と包みから、鍵の組を戻す。公開鍵だけを替えられていれば失敗する */
export async function openExchangeKeyPair(
  wrappingKey: WrappingKey<'exchange'>,
  account: string,
  publicKey: ExchangePublicKey,
  wrapped: Bytes,
): Promise<ExchangeKeyPair> {
  // 待つ間に元のバッファが変わっても、確かめた公開鍵を使う
  const own = toExchangePublicKey(publicKey);
  const secret = await unwrapSecret(wrappingKey, contextOf(account, own), wrapped);
  try {
    return { privateKey: await importPrivateKey(secret, own), publicKey: own };
  } finally {
    secret.fill(0);
  }
}

/** オーナーが、相手に渡す共有の VK を包む鍵 */
export function memberKeyFor(
  manager: ExchangeKeyPair,
  recipient: ExchangePublicKey,
): Promise<WrappingKey<'member'>> {
  return withShared(manager, recipient, 'sender', memberKeyFromShared);
}

/** オーナーから届いた、共有の VK の包みを開く鍵。公開鍵は、控えにある確かめたものを渡す */
export function memberKeyFrom(
  manager: ExchangePublicKey,
  recipient: ExchangeKeyPair,
): Promise<WrappingKey<'member'>> {
  return withShared(recipient, manager, 'recipient', memberKeyFromShared);
}

/** オーナーが替わったことの伝言を暗号化する鍵。譲るときはいまのオーナーが、引き継ぐときは選ばれた人が作る */
export function handoverKeyFor(
  manager: ExchangeKeyPair,
  recipient: ExchangePublicKey,
): Promise<HandoverKey> {
  return withShared(manager, recipient, 'sender', handoverKeyFromShared);
}

/**
 * オーナーが替わったことの伝言を開く鍵。公開鍵は、譲る伝言なら控えにある前のオーナーのもの、
 * 引き継ぎの伝言なら前のオーナーの名簿にある、選ばれた人のもの
 */
export function handoverKeyFrom(
  manager: ExchangePublicKey,
  recipient: ExchangeKeyPair,
): Promise<HandoverKey> {
  return withShared(recipient, manager, 'recipient', handoverKeyFromShared);
}

/** オーナーが、名前で招く相手への招待を暗号化する鍵。公開鍵は、相手の控えにあるものだけを渡す */
export function directInviteKeyFor(
  manager: ExchangeKeyPair,
  recipient: ExchangePublicKey,
): Promise<DirectInviteKey> {
  return withShared(manager, recipient, 'sender', directInviteKeyFromShared);
}

/** 届いた名前の招待を開く鍵。公開鍵は、相手の控えにあるものだけを渡す */
export function directInviteKeyFrom(
  manager: ExchangePublicKey,
  recipient: ExchangeKeyPair,
): Promise<DirectInviteKey> {
  return withShared(recipient, manager, 'recipient', directInviteKeyFromShared);
}

/** オーナーが、名簿の印を付ける鍵 */
export function rosterSealKeyFor(
  manager: ExchangeKeyPair,
  recipient: ExchangePublicKey,
): Promise<RosterSealKey> {
  return withShared(manager, recipient, 'sender', rosterSealKeyFromShared);
}

/** 名簿の印を開く鍵。公開鍵は、保管庫の控えにある、印を付けた代のオーナーのものを渡す */
export function rosterSealKeyFrom(
  manager: ExchangePublicKey,
  recipient: ExchangeKeyPair,
): Promise<RosterSealKey> {
  return withShared(recipient, manager, 'recipient', rosterSealKeyFromShared);
}

async function withShared<Key>(
  own: ExchangeKeyPair,
  other: ExchangePublicKey,
  ownRole: keyof ExchangeDirection,
  derive: (shared: Bytes, direction: ExchangeDirection) => Promise<Key>,
): Promise<Key> {
  const mine = toExchangePublicKey(own.publicKey);
  const theirs = toExchangePublicKey(other);
  const shared = await agree(own.privateKey, theirs);
  try {
    return await derive(
      shared,
      ownRole === 'sender'
        ? { sender: mine, recipient: theirs }
        : { sender: theirs, recipient: mine },
    );
  } finally {
    shared.fill(0);
  }
}

async function agree(privateKey: CryptoKey, publicKey: ExchangePublicKey): Promise<Bytes> {
  try {
    const imported = await crypto.subtle.importKey('raw', publicKey, CURVE, false, []);
    // Workers の型では、この項目の名前が違う。実行環境はどれも `public` を読む
    const algorithm = { name: CURVE.name, public: imported };
    return new Uint8Array(await crypto.subtle.deriveBits(algorithm, privateKey, KEY_LENGTH * 8));
  } catch {
    // 曲線の上にない点。元の例外は持ち出さない
    throw new CryptoError('invalid-input');
  }
}

function contextOf(account: string, publicKey: ExchangePublicKey): WrapContext {
  return { account, target: encodeBase64Url(publicKey), version: KEY_PAIR_VERSION };
}

async function exportPrivateKey(
  privateKey: CryptoKey,
  publicKey: ExchangePublicKey,
): Promise<ExchangePrivateKey> {
  const exported = await exportBytes('pkcs8', privateKey);
  const start = PKCS8_BEFORE_PRIVATE_KEY.length;
  const secret = exported.slice(start, start + KEY_LENGTH) as ExchangePrivateKey;
  // 並びの違う書き出し方をするブラウザで、鍵でない所を鍵として包まない
  const expected = encodePkcs8(secret, publicKey);
  const isExpected = equalInConstantTime(exported, expected);
  exported.fill(0);
  expected.fill(0);
  if (isExpected) return secret;
  secret.fill(0);
  throw new CryptoError('unsupported-format');
}

async function importPrivateKey(
  secret: ExchangePrivateKey,
  publicKey: ExchangePublicKey,
): Promise<CryptoKey> {
  const encoded = encodePkcs8(secret, publicKey);
  try {
    return await crypto.subtle.importKey('pkcs8', encoded, CURVE, false, ['deriveBits']);
  } catch {
    throw new CryptoError('invalid-input');
  } finally {
    encoded.fill(0);
  }
}

function encodePkcs8(secret: ExchangePrivateKey, publicKey: ExchangePublicKey): Bytes {
  return concatBytes(PKCS8_BEFORE_PRIVATE_KEY, secret, PKCS8_BEFORE_PUBLIC_KEY, publicKey);
}

async function exportBytes(format: 'raw' | 'pkcs8', key: CryptoKey): Promise<Bytes> {
  const exported = await crypto.subtle.exportKey(format, key);
  // Workers の型では、exportKey の戻り値が絞られていない
  if (!(exported instanceof ArrayBuffer)) throw new CryptoError('invalid-input');
  return new Uint8Array(exported);
}
