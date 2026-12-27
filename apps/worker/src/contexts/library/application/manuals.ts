import type { LibraryDependencies, ManualRefusal, OpenedBytes, OpenSession } from './ports.ts';

/**
 * 端末のために、説明書の PDF を取ってくる。中身は保存せず、そのまま流す
 * @returns 文字は、自分の側の理由。ManualRefusal は、取得元のせいで取ってこられなかった理由
 */
export async function fetchManual(
  { manuals, fetches, now }: LibraryDependencies,
  session: OpenSession,
  url: string,
): Promise<
  OpenedBytes | ManualRefusal | 'not-found' | 'unauthenticated' | 'read-only' | 'daily-limit'
> {
  if (!manuals) return 'not-found';
  // 行かないと分かっているものは、数えない
  if (!manuals.accepts(url)) return { reason: 'unreachable', retryable: false };
  const counted = await fetches.count(session, now());
  return counted === 'counted' ? manuals.open(url) : counted;
}
