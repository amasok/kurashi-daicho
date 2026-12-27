import { type Bytes, encodeFields, uint32, utf8, versionNumber } from './bytes.ts';
import { CryptoError } from './error.ts';
import { FORMAT_VERSION, open, seal } from './seal.ts';
import { type AccountKey, type ExchangePrivateKey, KEY_LENGTH, type VaultKey } from './secrets.ts';

/**
 * 包みの種類。`passkey` と `recovery` は AK を、`vault` と `agent` は VK を包む。
 * `exchange` は本人の鍵の組の秘密鍵を、`member` は共有の VK を (2 人だけの鍵で) 包む。
 * `shared` は共有の VK を、本人が AK から導いた鍵で包み直したもの。`vault` と分けるのは、
 * サーバーが共有の保管庫を「自分だけの保管庫」と偽れないようにするため
 */
export type WrapKind =
  'passkey' | 'recovery' | 'vault' | 'agent' | 'exchange' | 'member' | 'shared';

/** 包む鍵。種類を鍵と一緒に持ち、包みの種類との取り違えを防ぐ */
export interface WrappingKey<Kind extends WrapKind> {
  readonly kind: Kind;
  readonly key: CryptoKey;
}

type SecretOf<Kind extends WrapKind> = {
  passkey: AccountKey;
  recovery: AccountKey;
  vault: VaultKey;
  agent: VaultKey;
  exchange: ExchangePrivateKey;
  member: VaultKey;
  shared: VaultKey;
}[Kind];

/** 包みがどれのものか。開くときに 1 つでも違えば失敗する */
export interface WrapContext {
  /** アカウントの ID。`member` では、受け取る人 */
  readonly account: string;
  /** 対象の ID。種類ごとの決まりは docs/stage-2.md と docs/stage-5.md の「鍵」 */
  readonly target: string;
  /** 版。1 から始める */
  readonly version: number;
}

/** 形式の版 (1 バイト) + IV (12) + 暗号文 (32) + 認証タグ (16) を返す */
export async function wrapSecret<Kind extends WrapKind>(
  wrappingKey: WrappingKey<Kind>,
  context: WrapContext,
  secret: SecretOf<Kind>,
): Promise<Bytes> {
  if (secret.length !== KEY_LENGTH) throw new CryptoError('invalid-input');
  return seal(wrappingKey.key, additionalData(wrappingKey.kind, context), secret);
}

export async function unwrapSecret<Kind extends WrapKind>(
  wrappingKey: WrappingKey<Kind>,
  context: WrapContext,
  wrapped: Bytes,
): Promise<SecretOf<Kind>> {
  const secret = await open(
    wrappingKey.key,
    additionalData(wrappingKey.kind, context),
    wrapped,
    KEY_LENGTH,
  );
  return secret as SecretOf<Kind>;
}

export function additionalData(kind: WrapKind, context: WrapContext): Bytes {
  return encodeFields(
    utf8('torisetsu/key-wrap'),
    uint32(FORMAT_VERSION),
    utf8(context.account),
    utf8(kind),
    utf8(context.target),
    versionNumber(context.version),
  );
}
