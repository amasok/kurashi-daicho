import { linkHost, readLinkUrl } from './link-url.ts';

/** サーバーが取りに行く URL の長さの上限 */
export const MAX_MANUAL_URL_LENGTH = 2000;

/** 家や会社の中だけで使う名前。その下も含む */
const INNER_DOMAINS = ['localhost', 'local', 'internal', 'home.arpa'];

/**
 * サーバーが取りに行ってよい URL にそろえる。リンクの決まりに加えて、ポートの指定・IP アドレスの直書き・
 * 内側の名前を断る。転送の先も、1 回ごとにこれで確かめる
 * @param ownDomains 断るドメイン。その下も断る。自分と同じドメインへの要求は、Workers の守りの外を通ることがある
 * @returns 取りに行かないものなら undefined
 */
export function readManualUrl(
  text: string,
  ownDomains: readonly string[] = [],
): string | undefined {
  if (text.length > MAX_MANUAL_URL_LENGTH) return undefined;
  const { url } = readLinkUrl(text);
  if (url === undefined || url.length > MAX_MANUAL_URL_LENGTH) return undefined;
  // 443 は、読んだときに省かれている
  const host = linkHost(url);
  return host !== undefined && isPublicName(host, [...INNER_DOMAINS, ...ownDomains])
    ? url
    : undefined;
}

/** @param host 読んだ後の、行き先の名前。10 進や 16 進の IP アドレスは、もう点で区切った形になっている */
function isPublicName(host: string, refused: readonly string[]): boolean {
  if (/[:[\]]/.test(host)) return false;
  // `localhost.` は `localhost` と同じ所を指す
  const labels = host.replace(/\.+$/, '').split('.');
  const last = labels.at(-1) ?? '';
  if (labels.length < 2 || labels.includes('')) return false;
  // 数で終わる名前は、IP アドレスとして読まれる
  if (/^(?:\d+|0x[0-9a-f]*)$/.test(last)) return false;
  const name = labels.join('.');
  return !refused.some((domain) => name === domain || name.endsWith(`.${domain}`));
}
