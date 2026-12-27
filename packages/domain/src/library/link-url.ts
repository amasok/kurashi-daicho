/** リンクの URL の長さの上限 */
export const MAX_URL_LENGTH = 2048;

/** URL を受け付けられない理由 */
export type UrlProblem = 'not-https' | 'credentials' | 'too-long' | 'broken';

/**
 * 記録に入れてよい URL。`https:` で、利用者名とパスワードがなく、見えない文字も入らない。
 * 解釈がブラウザごとに違うと、片方の端末だけで記録を読めなくなるので、決まった文字だけで見分ける
 */
const LINK_URL =
  /^https:\/\/(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?(?:[/?#][\x21\x23-\x3b\x3d\x3f-\x7e]*)?$/;

/** この型は、ブラウザと Workers のどちらにもある分だけ */
declare const URL: new (text: string) => {
  readonly href: string;
  readonly host: string;
  readonly username: string;
  readonly password: string;
};

export const isLinkUrl = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_URL_LENGTH && LINK_URL.test(value);

/**
 * 行き先のドメイン。押したときの行き先と違わないように、ブラウザの解釈で読む。
 * 日本語のドメインは、似た文字で偽れないように `xn--` のまま出す
 * @returns 開けない URL なら undefined
 */
export function linkHost(url: string): string | undefined {
  try {
    return isLinkUrl(url) ? new URL(url).host : undefined;
  } catch {
    return undefined;
  }
}

/** 貼った文字を、記録に入れる形にそろえる。先へは取りに行かない */
export function readLinkUrl(
  text: string,
):
  | { readonly url: string; readonly problem?: never }
  | { readonly problem: UrlProblem; readonly url?: never } {
  const pasted = text.trim();
  if (pasted.length > MAX_URL_LENGTH) return { problem: 'too-long' };
  if (!/^https:\/\//i.test(pasted)) return { problem: 'not-https' };
  try {
    const { href, username, password } = new URL(pasted);
    if (username !== '' || password !== '') return { problem: 'credentials' };
    if (href.length > MAX_URL_LENGTH) return { problem: 'too-long' };
    return isLinkUrl(href) ? { url: href } : { problem: 'broken' };
  } catch {
    return { problem: 'broken' };
  }
}
