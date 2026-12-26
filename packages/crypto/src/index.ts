// 暗号の部品。Web 標準の WebCrypto だけを使い、端末と Workers の両方で動く。
export { hashAuthKey, verifyAuthKey } from './auth-key.ts';
export type { Bytes } from './bytes.ts';
export {
  deriveAuthKey,
  passkeyPrfInput,
  wrappingKeyFromAccountKey,
  wrappingKeyFromPrf,
  wrappingKeyFromRecoveryKey,
} from './derive.ts';
export {
  type DeviceKeyPair,
  type DeviceProofStatement,
  type DeviceStatusStatement,
  generateDeviceKeyPair,
  signDeviceProof,
  type UnlockStatement,
  verifyDeviceProof,
} from './device-proof.ts';
export { CryptoError, type CryptoErrorCode } from './error.ts';
export {
  formatRecoveryKey,
  generateRecoveryKey,
  matchesRecoveryKeyEnding,
  parseRecoveryKey,
} from './recovery-key.ts';
export {
  type AccountKey,
  type AuthKey,
  generateAccountKey,
  generateVaultKey,
  importVaultKey,
  type PrfOutput,
  type RecoveryKey,
  toAuthKey,
  toPrfOutput,
  type VaultKey,
} from './secrets.ts';
export {
  unwrapSecret,
  type WrapContext,
  type WrapKind,
  type WrappingKey,
  wrapSecret,
} from './wrap.ts';
