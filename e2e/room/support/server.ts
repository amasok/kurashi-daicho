import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import ts from 'typescript';

/** 部屋が外へ出そうとしたときに、届いたものを数えるサーバー */
export interface RecordingServer {
  readonly url: string;
  /** 届いた要求の道筋 */
  readonly requests: string[];
  stop(): Promise<void>;
}

type Page = Readonly<Record<string, readonly [type: string, body: string]>>;

/** 本番のヘッダに、stage-3.md の「ファイルを開く」の表の変更だけを加えて配る */
export function startApp(): Promise<RecordingServer> {
  const code = roomCode();
  const hash = `'sha256-${createHash('sha256').update(code).digest('base64')}'`;
  const policy = `default-src 'none'; script-src ${hash} 'wasm-unsafe-eval'; worker-src blob:`;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  const headers = appHeaders({
    'script-src': `'self' ${hash} 'wasm-unsafe-eval'`,
    'worker-src': `'self' blob:`,
    'img-src': `'self' blob:`,
  });
  return start(headers, page(roomHtml(code, meta), 'allow-scripts'));
}

/** 守りをすべて外したもの。確かめに使う方法が、守りがなければ外に届くことを示す */
export function startUnguardedApp(): Promise<RecordingServer> {
  return start({}, page(roomHtml(roomCode(), ''), null));
}

/** ほかのサイトの代わり */
export function startOtherSite(): Promise<RecordingServer> {
  return start({}, {});
}

function page(html: string, sandbox: string | null): Page {
  return {
    '/': ['text/html', '<!doctype html><title>アプリ</title><body><script src="/app.js"></script>'],
    '/app.js': [
      'text/javascript',
      `const ROOM = ${JSON.stringify({ html, sandbox })};\n${compile('app.ts')}`,
    ],
    '/service-worker.js': ['text/javascript', compile('service-worker.ts')],
  };
}

function roomCode(): string {
  const code = `const WORKER_CODE = ${JSON.stringify(compile('worker.ts'))};\n${compile('room.ts')}`;
  if (/<\/script|<!--/i.test(code)) throw new Error('HTML に入れられない文字がある');
  return code;
}

function roomHtml(code: string, meta: string): string {
  return `<!doctype html><meta charset="utf-8">${meta}<body><canvas width="2" height="2"></canvas><script type="module">${code}</script>`;
}

function compile(file: string): string {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.ESNext },
  });
  // ただのスクリプトとしても読めるように、モジュールの印を外す
  return outputText.replace(/^export \{\};$/m, '');
}

function appHeaders(changes: Record<string, string>): Record<string, string> {
  const file = readFileSync(new URL('../../../apps/web/public/_headers', import.meta.url), 'utf8');
  const headers = Object.fromEntries(
    [...file.matchAll(/^ {2}([\w-]+): (.+)$/gm)].map(([, name = '', value = '']) => [name, value]),
  );
  const policy = new Map(
    headers['Content-Security-Policy']?.split('; ').map((directive) => {
      const [name = '', ...values] = directive.split(' ');
      return [name, values.join(' ')];
    }),
  );
  for (const [name, value] of Object.entries(changes)) {
    if (!policy.has(name)) throw new Error(`本番の CSP に ${name} がない`);
    policy.set(name, value);
  }
  return {
    ...headers,
    'Content-Security-Policy': [...policy].map((directive) => directive.join(' ')).join('; '),
  };
}

async function start(headers: Record<string, string>, files: Page): Promise<RecordingServer> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    requests.push(pathname);
    const [type, body] = files[pathname] ?? ['text/plain', ''];
    response.writeHead(pathname in files ? 200 : 404, {
      ...headers,
      'Content-Type': `${type}; charset=utf-8`,
    });
    response.end(body);
  });
  server.on('upgrade', (request, socket) => {
    requests.push(request.url ?? '');
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}`, requests, stop: () => stop(server) };
}

function stop(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
    server.closeAllConnections();
  });
}
