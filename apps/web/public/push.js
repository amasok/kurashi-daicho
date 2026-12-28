// 期限とリマインダーの通知。ビルドが、Service Worker (sw.js) の先頭に入れる (vite.config.ts)。
// 届いたものは読まない。文は、続けて入れる composeNotice (src/app/push/) が端末の控えから作る。
// それがないか、失敗するか、遅れても、ここだけで決まった文を出す
/* global self, setTimeout, clearTimeout */

const DEADLINES = '/';
// 期限かリマインダーかは、届いただけでは分からない
const PLAIN = { title: 'お知らせがあります', body: '開いて確かめてください。' };
/** 文を待つ長さ (ミリ秒)。通知は、届いてから 5 秒のうちに出す */
const WAIT = 4_500;

self.addEventListener('push', (event) => {
  // 見えない通知を続けると、iPhone は許可を取り消す。何が届いても、必ず 1 つ出す
  event.waitUntil(notice().then((found) => show(found).catch(() => show(PLAIN))));
});

const show = async ({ title, body }) =>
  self.registration.showNotification(title, {
    body,
    // どの環境のアイコンにもある名前
    icon: '/apple-touch-icon.png',
    lang: 'ja',
    // 前のものと置き換える
    tag: 'reminder',
    renotify: true,
  });

/** 失敗しない。間に合わなかった文は、後から出さない */
function notice() {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(PLAIN), WAIT);
    const settle = (found) => {
      clearTimeout(timer);
      const isNotice = typeof found?.title === 'string' && typeof found.body === 'string';
      resolve(isNotice && found.title !== '' ? found : PLAIN);
    };
    Promise.resolve()
      .then(() => self.composeNotice())
      .then(settle, () => settle(null));
  });
}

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
