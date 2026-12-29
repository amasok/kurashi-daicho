import { useSyncExternalStore } from 'react';
import { isApple, leave } from './motion/stage.ts';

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
/** `goBack` を呼んで、まだ戻っていない。続けて押しても、2 つ戻らない */
let isBacking = false;
export const isLeaving = (): boolean => isBacking;

/** 画面を閉じている間の、いまの場所 */
let held: { readonly state: unknown; readonly url: string } | null = null;
const here = () => ({ state: window.history.state as unknown, url: window.location.href });

/**
 * 画面を閉じている間、ブラウザの「戻る」「進む」では移らない。見えていない画面の、入力の途中のものを失わないため
 * @returns また移れるようにする
 */
export function holdPath(): () => void {
  held = here();
  return () => {
    held = null;
  };
}

function moved(event: PopStateEvent): void {
  const isBack = isBacking;
  isBacking = false;
  if (held && !isBack) {
    window.history.pushState(held.state, '', held.url);
    return;
  }
  settle();
  // 前の画面が残っているうちに写す
  leave(currentPath(), 'pop', {
    isBack,
    // iPhone では、アプリのボタンでない「戻る」は、ほぼ端からの払い。動きは OS がもう付けている
    byOs: event.hasUAVisualTransition || (isApple && !isBack),
  });
  if (held) held = here();
  for (const listener of listeners) listener();
}

function shown(): void {
  isBacking = false;
}

function subscribe(listener: () => void): () => void {
  settle();
  if (listeners.size === 0) {
    window.addEventListener('popstate', moved);
    window.addEventListener('pageshow', shown);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener('popstate', moved);
    window.removeEventListener('pageshow', shown);
  };
}

export const usePath = () => useSyncExternalStore(subscribe, currentPath);

/**
 * @param back 戻る動きで移る。履歴の持ち方は変わらない
 * @param link 押したリンク。中の絵を、次の画面の絵へ動かす
 */
export function goTo(
  path: string,
  {
    replace = false,
    back = false,
    link = null,
  }: { replace?: boolean; back?: boolean; link?: Element | null } = {},
): void {
  if (path === window.location.pathname) return;
  // 戻るのを取り消して、ほかへ移る。`popstate` が届かないことがある
  isBacking = false;
  const keepsPlace = leave(path, replace ? 'replace' : 'push', { isBack: back, link });
  if (replace) {
    window.history.replaceState(window.history.state, '', path);
  } else {
    window.history.pushState(FROM_APP, '', path);
    if (!keepsPlace) window.scrollTo(0, 0);
  }
  if (held) held = here();
  for (const listener of listeners) listener();
}

/** 1 つ前の画面に戻る。アプリの外から直接来たときは、`fallback` へ */
export function goBack(fallback: string): void {
  const state = window.history.state as typeof FROM_APP | null;
  if (!state?.fromApp) goTo(fallback, { replace: true, back: true });
  else if (!isBacking) {
    isBacking = true;
    window.history.back();
  }
}
