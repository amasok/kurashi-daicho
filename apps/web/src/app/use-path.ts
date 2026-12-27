import { useSyncExternalStore } from 'react';

/** アプリの中から移ってきた印 */
const FROM_APP = { fromApp: true };

/** 前の版の道と、いまの道。残っているしおりやタブから開けるようにする */
const MOVED: Partial<Record<string, string>> = {
  '/deadlines': '/',
  '/search': '/list',
  '/disposed': '/list',
};

const currentPath = () => MOVED[window.location.pathname] ?? window.location.pathname;

/** 前の道なら、アドレスもいまの道にする */
function settle(): void {
  const path = currentPath();
  if (path !== window.location.pathname)
    window.history.replaceState(window.history.state, '', path);
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  const moved = () => {
    settle();
    listener();
  };
  settle();
  listeners.add(listener);
  window.addEventListener('popstate', moved);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', moved);
  };
}

export const usePath = () => useSyncExternalStore(subscribe, currentPath);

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
