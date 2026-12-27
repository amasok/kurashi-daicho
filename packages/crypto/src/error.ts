export type CryptoErrorCode =
  'invalid-input' | 'unsupported-format' | 'decryption-failed' | 'invalid-recovery-key' | 'expired';

/** 失敗の種類だけを持つ。鍵・平文・入力の値や、元の例外は入れない */
export class CryptoError extends Error {
  readonly code: CryptoErrorCode;

  constructor(code: CryptoErrorCode) {
    super(code);
    this.name = 'CryptoError';
    this.code = code;
  }
}
