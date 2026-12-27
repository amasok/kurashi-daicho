import { linkHost, readLinkUrl } from '../library/index.ts';

/** 通知の宛先の長さの上限 */
export const MAX_ENDPOINT_LENGTH = 1024;

/** 通知のサービスのホスト。このとおりの名前だけ */
const HOSTS = ['fcm.googleapis.com'];
/** この名前より前に、1 つ以上の名前が付くホスト */
const PARENT_HOSTS = ['push.apple.com', 'push.services.mozilla.com', 'notify.windows.com'];

/**
 * 通知の宛先として、サーバーが送ってよい URL か。端末から届く文字列なので、登録するときと、
 * 送る直前の両方で確かめる。ブラウザが作る宛先は、もうそろった形なので、そろえ直さずに断る
 */
export function isPushEndpoint(text: string): boolean {
  if (text.length > MAX_ENDPOINT_LENGTH || text.includes('#')) return false;
  // `:443` や空の利用者名は、読むと省かれる。省く前と違うことで分かる
  if (readLinkUrl(text).url !== text) return false;
  // ほかのポートは、名前の後ろに残るので、どれとも合わない
  const host = linkHost(text);
  return host !== undefined && (HOSTS.includes(host) || PARENT_HOSTS.some(isUnder(host)));
}

const isUnder = (host: string) => (parent: string) =>
  host.endsWith(`.${parent}`) &&
  !host
    .slice(0, -parent.length - 1)
    .split('.')
    .includes('');
