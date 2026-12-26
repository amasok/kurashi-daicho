// アプリの代わり。部屋を作り、口 (MessageChannel) だけでやりとりする
export {};

// server.ts が入れる。守りを外した部屋は、確かめ方そのものが効いているかを見るときだけ使う
declare const ROOM: { readonly html: string; readonly sandbox: string | null };

declare global {
  interface Window {
    openRoom: () => Promise<void>;
    /** 頼んで、返事を待つ */
    askRoom: (request: unknown) => Promise<unknown>;
    /** 頼むだけで、返事を待たない */
    tellRoom: (request: unknown) => void;
    /** この画面の CSP が断ったもの */
    violations: string[];
  }
}

let port: MessagePort | undefined;

window.violations = [];
document.addEventListener('securitypolicyviolation', ({ effectiveDirective, blockedURI }) => {
  window.violations.push(`${effectiveDirective} ${blockedURI}`);
});

window.openRoom = async () => {
  // 前の部屋は残す。捨てると、送りかけたものが止まり、漏れを見落とす
  const frame = document.createElement('iframe');
  if (ROOM.sandbox !== null) frame.setAttribute('sandbox', ROOM.sandbox);
  frame.srcdoc = ROOM.html;
  const loaded = new Promise((resolve) => {
    frame.onload = resolve;
  });
  document.body.append(frame);
  await loaded;
  const channel = new MessageChannel();
  port = channel.port1;
  // 部屋の origin は「なし」なので、行き先は指定できない。渡すのは口だけ
  frame.contentWindow?.postMessage(undefined, '*', [channel.port2]);
};

window.askRoom = (request) =>
  new Promise((resolve, reject) => {
    if (!port) throw new Error('部屋がない');
    port.onmessage = ({ data }: MessageEvent<{ value?: unknown; error?: string }>) => {
      if (data.error === undefined) resolve(data.value);
      else reject(new Error(data.error));
    };
    port.postMessage(request);
  });

window.tellRoom = (request) => {
  port?.postMessage(request);
};

void navigator.serviceWorker.register('/service-worker.js');
