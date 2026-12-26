import { useSyncExternalStore } from 'react';

/** アプリの中から移ってきた印 */
const FROM_APP = { fromApp: true };

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
  };
}

export const usePath = () => useSyncExternalStore(subscribe, () => window.location.pathname);

export function goTo(path: string, { replace = false } = {}): void {
  if (path === window.location.pathname) return;
  if (replace) {
    window.history.replaceState(window.history.state, '', path);
  } else {
    window.history.pushState(FROM_APP, '', path);
    window.scrollTo(0, 0);
  }
  for (const listener of listeners) listener();
}

/** 1 つ前の画面に戻る。アプリの外から直接来たときは、`fallback` へ */
export function goBack(fallback: string): void {
  const state = window.history.state as typeof FROM_APP | null;
  if (state?.fromApp) window.history.back();
  else goTo(fallback, { replace: true });
}
