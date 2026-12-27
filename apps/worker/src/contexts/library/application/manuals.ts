import type { LibraryDependencies, ManualRefusal, OpenedManual, OpenSession } from './ports.ts';

/**
 * 端末のために、説明書の PDF を取ってくる。中身は保存せず、そのまま流す
 * @returns 文字は、自分の側の理由。ManualRefusal は、取得元のせいで取ってこられなかった理由
 */
export async function fetchManual(
  { manuals, now }: LibraryDependencies,
  session: OpenSession,
  url: string,
): Promise<
  OpenedManual | ManualRefusal | 'not-found' | 'unauthenticated' | 'read-only' | 'daily-limit'
> {
  if (!manuals) return 'not-found';
  // 行かないと分かっているものは、数えない
  if (!manuals.source.accepts(url)) return { reason: 'unreachable', retryable: false };
  const counted = await manuals.fetches.count(session, now());
  return counted === 'counted' ? manuals.source.open(url) : counted;
}
