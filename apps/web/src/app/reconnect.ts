import type { View } from '../contexts/identity/index.ts';

/** 続けて失敗するほど、間をあける。最後の長さをくり返す */
const DELAYS = [3_000, 10_000, 30_000, 60_000];

/** サーバーに聞けなかった。電波が戻っても、端末から知らされるとは限らない */
const isCutOff = (view: View): boolean =>
  view.screen === 'open'
    ? view.connection === 'offline' || view.connection === 'trouble'
    : view.screen === 'unreachable' && (view.reason === 'offline' || view.reason === 'trouble');

interface Source {
  state(): { readonly view: View };
  subscribe(listener: () => void): unknown;
  wake(): Promise<void>;
}

/**
 * つながらなかったら、画面を見ている間だけ、確かめ直す
 * @returns 画面に戻ってきたときに呼ぶ。つながっていなければ、すぐ確かめ直して true
 */
export function keepReconnecting(identity: Source, isVisible: () => boolean): () => boolean {
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const follow = () => {
    if (!isCutOff(identity.state().view)) {
      stop();
      failures = 0;
      return;
    }
    if (timer !== null || !isVisible()) return;
    timer = setTimeout(retry, DELAYS[Math.min(failures, DELAYS.length - 1)]);
    failures += 1;
  };
  const retry = () => {
    timer = null;
    if (!isVisible()) return;
    void identity.wake().finally(follow);
  };
  identity.subscribe(follow);
  follow();
  return () => {
    if (!isCutOff(identity.state().view)) return false;
    stop();
    failures = 0;
    retry();
    return true;
  };
}
