import { type EmailAddress, parseEmailAddress } from '@torisetsu/domain/identity';
import type { Bytes } from '@torisetsu/crypto';
import { fromBase64Url, toBase64Url } from '../application/encoding.ts';
import type { EmailProtector, EncryptedEmail } from '../application/ports.ts';

export interface EmailKeys {
  /** アドレスを探すための HMAC の鍵 */
  readonly lookup: Bytes;
  /** コードの HMAC の鍵 */
  readonly code: Bytes;
  /** 暗号化の鍵。版ごとに持ち、いちばん新しい版で暗号化する */
  readonly encryption: ReadonlyMap<number, Bytes>;
}

const IV_LENGTH = 12;

/** 暗号文が何のものか。別のものの暗号文と入れ替えられても、開けないようにする */
type Use = 'account-email' | 'allowed-email' | 'waitlist-email';

export function emailProtector(keys: EmailKeys): EmailProtector {
  return {
    lookupHmac: (email) => emailLookupHmac(keys.lookup, email),
    codeHmac: (requestId, code) => hmac(keys.code, ['torisetsu/v1/email-code', requestId, code]),
    changeCodeHmac: ({ requestId, accountId, currentHmac }, code) =>
      hmac(keys.code, ['torisetsu/v1/email-change-code', requestId, accountId, currentHmac, code]),
    encrypt: (email, accountId) => encryptEmail(keys, email, 'account-email', accountId),
    decrypt: (email, accountId) => decryptEmail(keys, email, 'account-email', accountId),
    encryptAllowed: (email, id) => encryptEmail(keys, email, 'allowed-email', id),
    decryptAllowed: (email, id) => decryptEmail(keys, email, 'allowed-email', id),
    encryptWaiting: (email, id) => encryptEmail(keys, email, 'waitlist-email', id),
    decryptWaiting: (email, id) => decryptEmail(keys, email, 'waitlist-email', id),
  };
}

async function encryptEmail(
  keys: EmailKeys,
  email: EmailAddress,
  use: Use,
  ownerId: string,
): Promise<EncryptedEmail> {
  const keyVersion = Math.max(...keys.encryption.keys());
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: additionalData(use, ownerId, keyVersion) },
    await encryptionKey(keys, keyVersion),
    new TextEncoder().encode(email),
  );
  const joined = new Uint8Array(IV_LENGTH + sealed.byteLength);
  joined.set(iv);
  joined.set(new Uint8Array(sealed), IV_LENGTH);
  return { ciphertext: toBase64Url(joined), keyVersion };
}

/** アドレスを探すための値。運営者がアカウントを無効にする道具 (tools/disable-account/) も使う */
export function emailLookupHmac(key: Bytes, email: EmailAddress): Promise<string> {
  return hmac(key, ['torisetsu/v1/email-lookup', email]);
}

async function decryptEmail(
  keys: EmailKeys,
  { ciphertext, keyVersion }: EncryptedEmail,
  use: Use,
  ownerId: string,
): Promise<EmailAddress> {
  const bytes = fromBase64Url(ciphertext);
  const opened = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: bytes.slice(0, IV_LENGTH),
      additionalData: additionalData(use, ownerId, keyVersion),
    },
    await encryptionKey(keys, keyVersion),
    bytes.slice(IV_LENGTH),
  );
  const email = parseEmailAddress(new TextDecoder().decode(opened));
  if (email === undefined) throw new Error('invalid email');
  return email;
}

function encryptionKey(keys: EmailKeys, version: number): Promise<CryptoKey> {
  const key = keys.encryption.get(version);
  if (key === undefined) throw new Error('unknown email key version');
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function additionalData(use: Use, ownerId: string, keyVersion: number): Bytes {
  return encodeFields([`torisetsu/v1/${use}`, String(keyVersion), ownerId]);
}

async function hmac(key: Bytes, fields: string[]): Promise<string> {
  const algorithm = { name: 'HMAC', hash: 'SHA-256' };
  const imported = await crypto.subtle.importKey('raw', key, algorithm, false, ['sign']);
  return toBase64Url(
    new Uint8Array(await crypto.subtle.sign('HMAC', imported, encodeFields(fields))),
  );
}

/** 項目の切れ目があいまいにならない形でつなぐ */
function encodeFields(fields: string[]): Bytes {
  return new TextEncoder().encode(JSON.stringify(fields));
}
