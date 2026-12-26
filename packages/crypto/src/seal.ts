import { type Bytes, concatBytes, randomBytes } from './bytes.ts';
import { CryptoError } from './error.ts';

/** 形式の版。包み・記録・断片のどれも同じ。追加の認証データにも入れる */
export const FORMAT_VERSION = 1;

const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = 1 + IV_LENGTH;

/** 暗号文が平文より長くなる分 */
const OVERHEAD = HEADER_LENGTH + TAG_LENGTH;

/** 形式の版 (1 バイト) + IV (12) + 暗号文 + 認証タグ (16) を返す */
export async function seal(key: CryptoKey, additionalData: Bytes, plaintext: Bytes) {
  const iv = randomBytes(IV_LENGTH);
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData },
    key,
    plaintext,
  );
  return concatBytes(Uint8Array.of(FORMAT_VERSION), iv, new Uint8Array(sealed));
}

/** 平文の長さが先に分かるときは length に渡す。違えば、開く前に断る。空の平文は、どの形にもないので断る */
export async function open(
  key: CryptoKey,
  additionalData: Bytes,
  sealed: Bytes,
  length = Math.max(1, sealed.length - OVERHEAD),
): Promise<Bytes> {
  if (sealed.length === 0) throw new CryptoError('invalid-input');
  if (sealed[0] !== FORMAT_VERSION) throw new CryptoError('unsupported-format');
  if (sealed.length !== length + OVERHEAD) throw new CryptoError('invalid-input');
  const iv = sealed.slice(1, HEADER_LENGTH);
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData },
        key,
        sealed.subarray(HEADER_LENGTH),
      ),
    );
  } catch {
    throw new CryptoError('decryption-failed');
  }
}
