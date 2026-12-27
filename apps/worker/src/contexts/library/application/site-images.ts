import type { LibraryDependencies, OpenedBytes, OpenSession, SiteRefusal } from './ports.ts';

/** 自分の側の理由 */
type Refusal = 'unauthenticated' | 'read-only' | 'daily-limit';
const UNREACHABLE: SiteRefusal = { reason: 'unreachable', retryable: false };

/** 公式サイトのページから、代表の画像の URL を探す。ページの中身は返さず、保存もしない */
export async function findSiteImages(
  { site, fetches, now }: LibraryDependencies,
  session: OpenSession,
  url: string,
): Promise<readonly string[] | SiteRefusal | Refusal> {
  // 行かないと分かっているものは、数えない
  if (!site.accepts(url)) return UNREACHABLE;
  const counted = await fetches.count(session, now());
  return counted === 'counted' ? site.images(url) : counted;
}

/** 選んだ画像を、保存せず、そのまま端末へ流す */
export async function fetchSiteImage(
  { site, fetches, now }: LibraryDependencies,
  session: OpenSession,
  url: string,
): Promise<OpenedBytes | SiteRefusal | Refusal> {
  if (!site.accepts(url)) return UNREACHABLE;
  const counted = await fetches.count(session, now());
  return counted === 'counted' ? site.open(url) : counted;
}
