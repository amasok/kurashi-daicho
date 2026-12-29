/* eslint-disable no-console -- ログの出口はこのファイルだけにする */

import type { PushCounts } from '../contexts/reminder/application/send.ts';

// ログに出してよいのは、決まった文と数だけ。要求の中身や例外を引数で受け取らない。

export function logUnhandledError() {
  console.error('unhandled_error');
}

export function logMailFailure() {
  console.error('mail_failed');
}

/** 1 日 1 回の片付けで、1 つのアカウントの分だけができなかった。だれの分かは出さない */
export function logCleanUpFailure() {
  console.error('clean_up_failed');
}

/** D1 で数えていないファイルが、R2 で見つかった */
export function logUncountedFile() {
  console.error('uncounted_file');
}

/** その日のドル円を取れなかったか、使えない返事だった。続くなら、取得元の形か場所が変わっている */
export function logRateRefused() {
  console.error('rate_refused');
}

/** 通知の機能が入なのに、送るための鍵がないか、公開鍵と組になっていない */
export function logPushKeysUnusable() {
  console.error('push_keys_unusable');
}

/** 送った数だけを出す。端末も宛先も出さない */
export function logPushes({ sent, gone, retry, refused }: PushCounts) {
  console.log(
    `pushes sent=${String(sent)} gone=${String(gone)} retry=${String(retry)} refused=${String(refused)}`,
  );
}
