// 部屋の画面の側。Worker を動かし、アプリから渡された口を、そのまま渡すだけ
export {};

// ビルドのときに、worker.ts をまとめたものが前に付く (vite.config.ts)
declare const WORKER_CODE: string;

// Chromium は、origin のない部屋では blob: の module の Worker を動かせないので、ただのスクリプトにする
const worker = new Worker(
  URL.createObjectURL(new Blob([WORKER_CODE], { type: 'text/javascript' })),
);

addEventListener('message', function connect({ source, ports: [port] }) {
  // 口は、アプリから 1 度だけ受け取る
  if (source !== parent || !port) return;
  removeEventListener('message', connect);
  worker.postMessage('connect', [port]);
});
