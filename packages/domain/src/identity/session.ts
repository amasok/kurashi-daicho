/**
 * - `registration`: 登録用。確かめたアドレスでの登録だけができる
 * - `key-pending`: 鍵待ち。鍵の包みの受け取りと、鍵を開く証しの提出ができる
 * - `open`: 開いた。中身の暗号文を読み書きできる
 */
export type SessionState = 'registration' | 'key-pending' | 'open';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const SESSION_LIFETIME = {
  registration: 15 * MINUTE,
  keyPending: 15 * MINUTE,
  openOnRememberedDevice: 30 * 24 * HOUR,
  /** 「この端末を覚える」を外したとき */
  openOnOtherDevice: 12 * HOUR,
} as const;
