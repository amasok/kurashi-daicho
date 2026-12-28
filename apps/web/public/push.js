// 期限とリマインダーの通知。ビルドが、Service Worker (sw.js) の先頭に入れる (vite.config.ts)。
// 鍵と端末の DB には触らない。届いたものは読まず、決まった文だけを出す
/* global self */

const DEADLINES = '/';

self.addEventListener('push', (event) => {
  // 見えない通知を続けると、iPhone は許可を取り消す。何が届いても、必ず 1 つ出す
  event.waitUntil(
    // 期限かリマインダーかは、届いただけでは分からない
    self.registration.showNotification('お知らせがあります', {
      body: '開いて確かめてください。',
      // どの環境のアイコンにもある名前
      icon: '/apple-touch-icon.png',
      lang: 'ja',
      // 前のものと置き換える
      tag: 'reminder',
      renotify: true,
    }),
  );
});

// リマインダーの合図も受けられる版かを、画面が聞く (reminder の infrastructure/push.ts)。1 つ前の版は答えない
self.addEventListener('message', (event) => {
  if (event.data === 'receives-signals') event.ports[0]?.postMessage(true);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openDeadlines());
});

/** 開いている画面があればそこを、なければ新しく開く */
async function openDeadlines() {
  const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const [page] = [...pages].sort((a, b) => Number(b.focused) - Number(a.focused));
  if (page) {
    try {
      // 期限の画面に移るかは、画面が決める。打ちかけの入力を消さないため (app.tsx)
      const shown = await page.focus();
      shown.postMessage('open-deadlines');
      return;
    } catch {
      // 閉じかけていた。新しく開く
    }
  }
  await self.clients.openWindow(DEADLINES);
}
