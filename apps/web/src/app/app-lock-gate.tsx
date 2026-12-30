import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { AppLockControl } from '../contexts/identity/index.ts';
import { AppLockScreen } from '../contexts/identity/ui/app-lock-screen.tsx';
import { finish } from './motion/stage.ts';
import { holdPath } from './use-path.ts';

/** 画面が見えなくなった・戻ったことと、撮影などで離れることを、ロックに伝える */
export function watchAway(lock: AppLockControl): void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const left = () => {
    lock.left();
    // 裏では遅れることがある。戻ったときにも確かめる
    timer ??= setInterval(lock.check, 10_000);
  };
  const returned = () => {
    clearInterval(timer);
    timer = undefined;
    lock.returned();
  };
  const follow = () => {
    if (document.visibilityState === 'hidden') left();
    else returned();
  };
  document.addEventListener('visibilitychange', follow);
  window.addEventListener('pagehide', left);
  window.addEventListener('pageshow', follow);
  if (document.visibilityState === 'hidden') left();

  const touched = () => {
    lock.touched();
  };
  for (const type of ['pointerdown', 'keydown']) {
    document.addEventListener(type, touched, { capture: true, passive: true });
  }
  let picked: (() => void) | null = null;
  const isPicker = ({ target }: Event) =>
    target instanceof HTMLInputElement && target.type === 'file';
  document.addEventListener(
    'click',
    (event) => {
      if (isPicker(event)) picked = lock.expectAway();
    },
    { capture: true },
  );
  // 選び終わったか、やめた
  for (const type of ['change', 'cancel']) {
    document.addEventListener(
      type,
      (event) => {
        if (isPicker(event)) picked?.();
      },
      { capture: true },
    );
  }
}

/**
 * ロックしている間は、アプリの画面をまるごと文書から外し、代わりに確かめの画面を置く。
 * 外した画面は動いたまま残るので、入力の途中のものも、開いたときにそのまま続けられる
 */
export function guardScreen(lock: AppLockControl, root: HTMLElement): void {
  const place = document.createElement('div');
  place.id = 'app-lock';
  const screen = createRoot(place);
  let restore: (() => void) | null = null;
  const follow = () => {
    const { phase, covered } = lock.state();
    document.documentElement.toggleAttribute('data-covered', covered);
    if (phase === 'locked' && !restore) {
      restore = takeOut(root, place);
      screen.render(
        <StrictMode>
          <AppLockScreen lock={lock} />
        </StrictMode>,
      );
    } else if (phase === 'open' && restore) {
      const putBack = restore;
      restore = null;
      screen.render(null);
      putBack();
    }
  };
  lock.subscribe(follow);
  follow();
}

/** @returns 元の見え方に戻す。文書から外すと、送った位置・最前面のダイアログ・フォーカスは失われる */
function takeOut(root: HTMLElement, place: HTMLElement): () => void {
  // 画面の移りかわりの写しは、root の外にある
  finish();
  const [x, y, path] = [window.scrollX, window.scrollY, window.location.pathname];
  const focused = document.activeElement;
  const scrolled = [...root.querySelectorAll('*')].flatMap((element) =>
    element.scrollTop !== 0 || element.scrollLeft !== 0
      ? [{ element, left: element.scrollLeft, top: element.scrollTop }]
      : [],
  );
  const release = holdPath();
  root.replaceWith(place);
  window.scrollTo(0, 0);
  return () => {
    release();
    place.replaceWith(root);
    // このアプリのダイアログは、どれも最前面に出す
    for (const dialog of root.querySelectorAll<HTMLDialogElement>('dialog[open]')) {
      dialog.removeAttribute('open');
      dialog.showModal();
    }
    for (const { element, left, top } of scrolled) element.scrollTo(left, top);
    if (window.location.pathname === path) window.scrollTo(x, y);
    const target =
      focused instanceof HTMLElement && focused !== document.body && root.contains(focused)
        ? focused
        : root.querySelector<HTMLElement>('h1[tabindex]');
    target?.focus({ preventScroll: true });
  };
}
