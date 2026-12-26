// PDF を描く「部屋」の試し。srcdoc の中で、アプリから渡された口だけを使って動く
export {};

// server.ts が、worker.ts の中身を入れる
declare const WORKER_CODE: string;

type Request =
  | { type: 'draw'; wasm: Uint8Array<ArrayBuffer> }
  | { type: 'reach' }
  | { type: 'probe'; name: string; url: string };

// Chromium は、origin のない部屋では blob: の module の Worker を動かせないので、ただのスクリプトにする
const worker = new Worker(
  URL.createObjectURL(new Blob([WORKER_CODE], { type: 'text/javascript' })),
);

function askWorker(message: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<{ value?: unknown; error?: string }>) => {
      if (data.error === undefined) resolve(data.value);
      else reject(new Error(data.error));
    };
    worker.onerror = () => {
      reject(new Error('Worker が動かない'));
    };
    worker.postMessage(message);
  });
}

function add(name: string, attributes: Record<string, string>) {
  const element = document.createElement(name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  document.body.append(element);
  return element;
}

/** 乗っ取られた部屋が、外へ送ろうとする方法。始めるだけで、結果は待たない */
const probes: Record<string, (url: string) => unknown> = {
  fetch: (url) => fetch(url, { mode: 'no-cors' }),
  xhr: (url) => {
    const request = new XMLHttpRequest();
    request.open('GET', url);
    request.send();
  },
  beacon: (url) => navigator.sendBeacon(url, 'x'),
  websocket: (url) => new WebSocket(url.replace('http', 'ws')),
  'event-source': (url) => new EventSource(url),
  image: (url) => add('img', { src: url }),
  stylesheet: (url) => add('link', { rel: 'stylesheet', href: url }),
  prefetch: (url) => add('link', { rel: 'prefetch', href: url }),
  preload: (url) => add('link', { rel: 'preload', as: 'image', href: url }),
  font: (url) => new FontFace('probe', `url(${url})`).load(),
  script: (url) => add('script', { src: url }),
  import: (url) => import(url),
  frame: (url) => add('iframe', { src: url }),
  object: (url) => add('object', { data: url }),
  video: (url) => add('video', { src: url }),
  form: (url) => {
    (add('form', { action: url, method: 'post' }) as HTMLFormElement).submit();
  },
  popup: (url) => open(url),
  navigate: (url) => {
    location.href = url;
  },
};

async function probe({ name, url }: { name: string; url: string }) {
  await (name in probes ? probes[name]?.(url) : askWorker({ type: 'probe', name, url }));
}

/** アプリの持ち物に届くかを試す。値は、届いたものか、断られた印 */
async function reach() {
  const attempt = async (action: () => unknown) => {
    try {
      return String(await action());
    } catch {
      return '断られた';
    }
  };
  return {
    origin,
    parent: await attempt(() => parent.document.title),
    top: await attempt(() => top?.location.href),
    // WebKit は断らずに、空の文字列を返す
    cookie: await attempt(() => document.cookie || Promise.reject(new Error())),
    localStorage: await attempt(() => localStorage.length),
    indexedDB: await attempt(
      () =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open('app');
          request.onsuccess = resolve;
          request.onerror = reject;
        }),
    ),
    caches: await attempt(() => caches.keys()),
    serviceWorker: await attempt(() => navigator.serviceWorker.getRegistrations()),
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
    eval: await attempt(() => new Function('return "動いた"')()),
    workerEval: await attempt(() => askWorker({ type: 'eval' })),
    inlineScript: await attempt(() => {
      const script = document.createElement('script');
      script.textContent = 'document.title = "動いた"';
      document.head.append(script);
      if (document.title !== '動いた') throw new Error();
      return document.title;
    }),
  };
}

async function draw(request: Request) {
  const bitmap = (await askWorker(request)) as ImageBitmap;
  const context = document.querySelector('canvas')?.getContext('2d');
  if (!context) throw new Error('canvas が使えない');
  context.drawImage(bitmap, 0, 0);
  return Array.from(context.getImageData(0, 0, 1, 1).data);
}

addEventListener('message', function connect({ source, ports: [port] }) {
  // 口は、アプリから 1 度だけ受け取る
  if (source !== parent || !port) return;
  removeEventListener('message', connect);
  port.onmessage = ({ data }: MessageEvent<Request>) => {
    if (data.type === 'probe') {
      void probe(data).catch(() => undefined);
      return;
    }
    const answer = () => (data.type === 'draw' ? draw(data) : reach());
    answer().then(
      (value) => {
        port.postMessage({ value });
      },
      (error: unknown) => {
        port.postMessage({ error: String(error) });
      },
    );
  };
});
