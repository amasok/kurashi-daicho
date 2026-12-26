/** ログに出してよいのは、決まった文だけ。要求の中身や例外を引数で受け取らない。 */
export function logUnhandledError() {
  // eslint-disable-next-line no-console -- ログの出口はこのファイルだけにする
  console.error('unhandled_error');
}
