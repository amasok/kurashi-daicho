const CHECK_INTERVAL_MS = 60 * 60 * 1000;

export interface Updates {
  subscribe: (listener: () => void) => () => void;
  /** 新しい版を端末に置き終え、切り替えを待っているか */
  isReady: () => boolean;
  /** 新しい版に切り替えて、画面を読み直す */
  apply: () => void;
}

/**
 * Service Worker を登録し、新しい版を見張る。
 *
 * - 使っている間に見つけた版は、知らせるだけにする。打ちかけの入力を消さないため
 * - 起動したときに前から待っている版があれば、すぐに切り替える。知らせを押さない人の
 *   端末に、古い画面が残り続けないようにするため
 *
 * @param keepsPage 読み直すと消えるものを持って起動した。待っている版も、知らせるだけにする
 */
export function startServiceWorker(keepsPage: boolean): Updates {
  const listeners = new Set<() => void>();
  let ready = false;
  let registration: ServiceWorkerRegistration | undefined;

  const announce = () => {
    ready = true;
    for (const listener of listeners) listener();
  };

  const apply = () => {
    const waiting = registration?.waiting;
    if (!waiting) {
      // ほかのタブが先に切り替えた。読み直すだけで新しい版になる
      window.location.reload();
      return;
    }
    waiting.addEventListener('statechange', () => {
      if (waiting.state === 'activated') window.location.reload();
    });
    waiting.postMessage({ type: 'SKIP_WAITING' });
  };

  const watch = (found: ServiceWorkerRegistration) => {
    registration = found;
    if (found.waiting) {
      if (keepsPage) announce();
      else apply();
      return;
    }

    const watchInstalling = () => {
      const { installing } = found;
      installing?.addEventListener('statechange', () => {
        // はじめての登録では、前の版がないので知らせない
        if (installing.state === 'installed' && found.active) announce();
      });
    };
    watchInstalling();
    found.addEventListener('updatefound', watchInstalling);

    // 電波がないときの失敗は、次の機会に確かめ直すので無視する
    const check = () => {
      found.update().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') check();
    });
    window.addEventListener('online', check);
    window.setInterval(check, CHECK_INTERVAL_MS);
  };

  navigator.serviceWorker
    .register('/sw.js', { updateViaCache: 'none' })
    // 登録できなくても、つながっている間は使える
    .then(watch, () => undefined);

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isReady: () => ready,
    apply,
  };
}
