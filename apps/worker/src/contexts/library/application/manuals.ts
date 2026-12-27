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
  const counted = await manuals.fetches.count(session, now());
  return counted === 'counted' ? manuals.source.open(url) : counted;
}
