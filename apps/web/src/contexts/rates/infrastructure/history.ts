import { unpackRates, type UsdRate } from '@torisetsu/domain/rates';

/**
 * 1999 年からのドル円。`tools/usd-rates` で作る。Service Worker がほかの画面のファイルと一緒に端末に置くので、
 * 圏外でも読める。Service Worker がまだ受け持っていない画面では、読んだことがサーバーに伝わるので、`followRates` が
 * 全員の分を先に読む
 */
export async function usdHistory(): Promise<readonly UsdRate[]> {
  const rates = unpackRates((await import('./usd-history.json')).default);
  if (!rates) throw new Error('unreadable rates');
  return rates;
}
