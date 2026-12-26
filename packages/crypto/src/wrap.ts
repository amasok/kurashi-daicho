import { type Bytes, concatBytes, encodeFields, randomBytes, uint32, utf8 } from './bytes.ts';
import { CryptoError } from './error.ts';
import { type AccountKey, KEY_LENGTH, type VaultKey } from './secrets.ts';

/** 包みの種類。`passkey` と `recovery` は AK を、`vault` は VK を包む */
export type WrapKind = 'passkey' | 'recovery' | 'vault';

/** 包む鍵。種類を鍵と一緒に持ち、包みの種類との取り違えを防ぐ */
export interface WrappingKey<Kind extends WrapKind = WrapKind> {
  readonly kind: Kind;
  readonly key: CryptoKey;
}

type SecretOf<Kind extends WrapKind> = {
  passkey: AccountKey;
  recovery: AccountKey;
  vault: VaultKey;
}[Kind];

/** 包みがどれのものか。開くときに 1 つでも違えば失敗する */
export interface WrapContext {
  /** アカウントの ID */
  readonly account: string;
  /** 対象の ID。パスキーは認証器の ID、復旧キーはアカウントの ID、保管庫は保管庫の ID */
  readonly target: string;
  /** 鍵の版。1 から始める */
  readonly version: number;
}

const FORMAT_VERSION = 1;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = 1 + IV_LENGTH;
const WRAPPED_LENGTH = HEADER_LENGTH + KEY_LENGTH + TAG_LENGTH;

/** 形式の版 (1 バイト) + IV (12) + 暗号文 (32) + 認証タグ (16) を返す */
export async function wrapSecret<Kind extends WrapKind>(
  wrappingKey: WrappingKey<Kind>,
  context: WrapContext,
  secret: SecretOf<Kind>,
): Promise<Bytes> {
  if (secret.length !== KEY_LENGTH) throw new CryptoError('invalid-input');
  const iv = randomBytes(IV_LENGTH);
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: additionalData(wrappingKey.kind, context) },
    wrappingKey.key,
    secret,
  );
  return concatBytes(Uint8Array.of(FORMAT_VERSION), iv, new Uint8Array(sealed));
}

export async function unwrapSecret<Kind extends WrapKind>(
  wrappingKey: WrappingKey<Kind>,
  context: WrapContext,
  wrapped: Bytes,
): Promise<SecretOf<Kind>> {
  if (wrapped.length === 0) throw new CryptoError('invalid-input');
  if (wrapped[0] !== FORMAT_VERSION) throw new CryptoError('unsupported-format');
  if (wrapped.length !== WRAPPED_LENGTH) throw new CryptoError('invalid-input');
  const algorithm = {
    name: 'AES-GCM',
    iv: wrapped.slice(1, HEADER_LENGTH),
    additionalData: additionalData(wrappingKey.kind, context),
  };
  try {
    const secret = await crypto.subtle.decrypt(
      algorithm,
      wrappingKey.key,
      wrapped.slice(HEADER_LENGTH),
    );
    return new Uint8Array(secret) as SecretOf<Kind>;
  } catch {
    throw new CryptoError('decryption-failed');
  }
}

export function additionalData(kind: WrapKind, context: WrapContext): Bytes {
  if (context.version === 0) throw new CryptoError('invalid-input');
  return encodeFields(
    utf8('torisetsu/key-wrap'),
    uint32(FORMAT_VERSION),
    utf8(context.account),
    utf8(kind),
    utf8(context.target),
    uint32(context.version),
  );
}
