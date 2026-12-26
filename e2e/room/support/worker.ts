// 部屋の Worker。WebAssembly と canvas を、アプリから渡されたものだけで動かす
export {};

type Request =
  | { type: 'draw'; wasm: Uint8Array<ArrayBuffer> }
  | { type: 'eval' }
  | { type: 'probe'; name: string; url: string };

const probes: Record<string, (url: string) => unknown> = {
  'worker-fetch': (url) => fetch(url, { mode: 'no-cors' }),
  'worker-xhr': (url) => {
    const request = new XMLHttpRequest();
    request.open('GET', url);
    request.send();
  },
  'worker-websocket': (url) => new WebSocket(url.replace('http', 'ws')),
  'worker-import': (url) => import(url),
  'worker-import-scripts': (url) => {
    (self as unknown as { importScripts(url: string): void }).importScripts(url);
  },
  // 中でもう 1 つ Worker を作っても、守りは引き継がれる
  'worker-nested': (url) => {
    const code = `fetch(${JSON.stringify(url)}, { mode: 'no-cors' })`;
    return new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  },
};

const answers = {
  async draw({ wasm }: Request & { type: 'draw' }) {
    const { instance } = await WebAssembly.instantiate(wasm);
    const add = instance.exports.add as (a: number, b: number) => number;
    const canvas = new OffscreenCanvas(2, 2);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas が使えない');
    context.fillStyle = `rgb(${String(add(100, 23))}, 45, 67)`;
    context.fillRect(0, 0, 2, 2);
    return canvas.transferToImageBitmap();
  },
  eval() {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
    return Promise.resolve(new Function('return "動いた"')() as string);
  },
  async probe({ name, url }: Request & { type: 'probe' }) {
    await probes[name]?.(url);
  },
};

addEventListener('message', ({ data }: MessageEvent<Request>) => {
  const answer = async () => answers[data.type](data as never);
  answer().then(
    (value) => {
      postMessage({ value });
    },
    (error: unknown) => {
      postMessage({ error: String(error) });
    },
  );
});
