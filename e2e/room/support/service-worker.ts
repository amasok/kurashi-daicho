// アプリの画面を端末に置く。部屋の分は置かない (srcdoc なので、読みに行かない)
export {};

interface WorkerEvent extends Event {
  readonly request: Request;
  waitUntil(promise: Promise<unknown>): void;
  respondWith(response: Promise<Response>): void;
}

addEventListener('install', (event) => {
  (event as WorkerEvent).waitUntil(
    caches.open('app').then((cache) => cache.addAll(['/', '/app.js'])),
  );
});

addEventListener('fetch', (event) => {
  const { request } = event as WorkerEvent;
  (event as WorkerEvent).respondWith(
    caches.match(request).then((cached) => cached ?? fetch(request)),
  );
});
