/* eslint-disable no-console -- ログの出口はこのファイルだけにする */

// ログに出してよいのは、決まった文だけ。要求の中身や例外を引数で受け取らない。

export function logUnhandledError() {
  console.error('unhandled_error');
}

export function logMailFailure() {
  console.error('mail_failed');
}

/** D1 で数えていないファイルが、R2 で見つかった */
export function logUncountedFile() {
  console.error('uncounted_file');
}
