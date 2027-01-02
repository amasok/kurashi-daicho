import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { build, defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

let outDir: string;

// 本番の見た目は、本番に出す build だけにする。ほかはすべて開発の見た目にする。
// 名前と色は、環境ごとのマニフェストだけに書く
const publicDir = resolve(
  import.meta.dirname,
  'public',
  process.env.DEPLOY_ENVIRONMENT === 'production' ? 'production' : 'development',
);
const look = JSON.parse(readFileSync(resolve(publicDir, 'manifest.webmanifest'), 'utf8')) as {
  name: string;
  theme_color: string;
};

function sha256(...parts: (string | Buffer)[]) {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash;
}

const integrity = (content: string | Buffer) => `sha256-${sha256(content).digest('base64')}`;

// PDF を描く部屋 (docs/stage-3.md の「ファイルを開く」)。
// 部屋は通信できないので、使うものは 2 つのファイルにまとめ、アプリが読んで渡す
const room = await buildRoom();
const roomIntegrity = integrity(room.code);
const headers = withRoomHash(readFileSync(new URL('./public/_headers', import.meta.url), 'utf8'));

/** ほかのファイルを読みに行かない、1 つのただのスクリプトにする */
async function compile(entry: string) {
  const root = import.meta.dirname;
  const result = await build({
    configFile: false,
    root,
    logLevel: 'warn',
    publicDir: false,
    build: {
      write: false,
      modulePreload: false,
      rolldownOptions: {
        input: resolve(root, 'src/app', entry),
        // 部屋では blob: の Worker に、通知では sw.js の一部にするので、モジュールにしない
        output: { format: 'iife' },
        transform: { define: { 'import.meta': '{}' } },
      },
    },
  });
  const [output, ...others] = [result].flat().flatMap((one) => ('output' in one ? one.output : []));
  if (output?.type !== 'chunk' || others.length > 0) throw new Error(`${entry} が 1 つにならない`);
  return output.code;
}

async function buildRoom() {
  const root = import.meta.dirname;
  const [worker, room] = await Promise.all([
    compile('pdf/room/worker.ts'),
    compile('pdf/room/room.ts'),
  ]);
  // HTML の中に置くので、タグに見える文字を残さない
  const workerCode = JSON.stringify(worker).replaceAll('<', '\\x3c');
  const code = `const WORKER_CODE=${workerCode};\n${room}`;
  if (/<\/script|<!--|\r|\0/i.test(code)) throw new Error('HTML に入れられない文字がある');

  const from = (folder: string, pattern: RegExp) => {
    const path = resolve(root, '../../node_modules/pdfjs-dist', folder);
    return readdirSync(path)
      .filter((name) => pattern.test(name))
      .map((name) => [name, readFileSync(resolve(path, name))] as const);
  };
  // 名前は PDF.js が頼むときの種類とファイル名。PDF のスクリプト用の quickjs は入れない
  const files = [
    ...from('cmaps', /\.bcmap$/).map(([name, content]) => [`cMapUrl/${name}`, content] as const),
    ...from('standard_fonts', /\.(?:pfb|ttf)$/).map(
      ([name, content]) => [`standardFontDataUrl/${name}`, content] as const,
    ),
    ...from('wasm', /^(?:openjpeg|jbig2)\.wasm$/).map(
      ([name, content]) => [`wasmUrl/${name}`, content] as const,
    ),
  ];
  const licenses = [
    ...from('.', /^LICENSE$/),
    ...from('cmaps', /^LICENSE/),
    ...from('standard_fonts', /^LICENSE/),
    ...from('wasm', /^LICENSE_(?:PDFJS_)?(?:OPENJPEG|JBIG2)$/),
  ];
  return {
    code,
    files: pack(files),
    licenses: licenses.map(([, content]) => content.toString()).join('\n\n----\n\n'),
  };
}

/** 目次の長さ (4 バイト)、目次 (名前と大きさの JSON)、中身の順に並べる */
function pack(files: (readonly [name: string, content: Buffer])[]) {
  const index = Buffer.from(JSON.stringify(files.map(([name, { length }]) => [name, length])));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(index.length);
  return Buffer.concat([size, index, ...files.map(([, content]) => content)]);
}

function withRoomHash(source: string) {
  const parts = source.split("'sha256-PDF_ROOM'");
  if (parts.length !== 2)
    throw new Error('_headers に、部屋のハッシュを入れる所がちょうど 1 つない');
  return parts.join(`'${roomIntegrity}'`);
}

function pdfRoom(): Plugin {
  const short = (content: string | Buffer) => sha256(content).digest('hex').slice(0, 8);
  // .html にすると、アプリと同じ origin のページとして開けてしまう
  const served = {
    [`assets/pdf-room-${short(room.code)}.js`]: room.code,
    [`assets/pdf-files-${short(room.files)}.bin`]: room.files,
    'licenses/pdf.txt': room.licenses,
  };
  const [code, files] = Object.keys(served);
  return {
    name: 'pdf-room',
    config: () => ({
      define: {
        __PDF_ROOM__: JSON.stringify({
          code: { url: `/${code ?? ''}`, integrity: roomIntegrity },
          files: { url: `/${files ?? ''}`, integrity: integrity(room.files) },
        }),
      },
    }),
    configureServer: ({ middlewares }) => {
      middlewares.use((request, response, next) => {
        const content = served[request.url?.slice(1) ?? ''];
        if (content === undefined) next();
        else response.end(content);
      });
    },
    generateBundle() {
      for (const [fileName, source] of Object.entries(served)) {
        this.emitFile({ type: 'asset', fileName, source });
      }
    },
    writeBundle() {
      writeFileSync(resolve(outDir, '_headers'), headers);
    },
  };
}

/**
 * 期限の通知を出すところ (public/push.js) を、できあがった sw.js の先頭に入れる。別のファイルにして
 * importScripts で読むと、中身を確かめられず、配り直しの途中に読めなかったとき、中身のない
 * Service Worker が置かれる。workbox の部品を待つ前に登録するので、起こされた通知を逃さない。
 *
 * 文を作るところ (src/app/push/) は、その後に入れる。読み込みで失敗しても、決まった文は出る
 */
function pushScript(): Plugin {
  return {
    name: 'push-script',
    apply: 'build',
    closeBundle: {
      order: 'post',
      async handler() {
        const path = resolve(outDir, 'sw.js');
        const compose = await compile('push/main.ts');
        const push = readFileSync(resolve(import.meta.dirname, 'public/push.js'), 'utf8');
        // workbox の部品と、名前がぶつからないように囲む
        const parts = [
          `(() => {\n${push}})();`,
          `try {\n${compose}\n} catch {}`,
          readFileSync(path, 'utf8'),
        ];
        writeFileSync(path, parts.join('\n'));
      },
    },
  };
}

/** 2 つの塊で使うものの名前。bundler が付ける、中の 1 つのファイルの名前から引く */
const SHARED_CHUNKS: Partial<Record<string, string>> = {
  'agent-settings': 'household-parts',
  'warranty-choice': 'photo-parts',
};

export default defineConfig({
  publicDir,
  define: {
    // index.html の中の %APP_NAME% と %THEME_COLOR% も、これで替わる
    'import.meta.env.APP_NAME': JSON.stringify(look.name),
    'import.meta.env.THEME_COLOR': JSON.stringify(look.theme_color),
    __APP_VERSION__: JSON.stringify(process.env.APP_VERSION ?? 'dev'),
  },
  build: {
    rolldownOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        // 紹介のページ。JavaScript のない、ただの HTML (docs/design.md の「紹介のページ」)
        about: resolve(import.meta.dirname, 'about/index.html'),
      },
      output: {
        // 2 つの塊で使うものは、bundler が別の塊に分ける。記録の画面とお金の分と、記録の画面と写真の分と、
        // 設定からとオーナーの替わる画面の分の 3 つ。中の 1 つのファイルの名前が付くので、分かる名前に替える。中身が変わって名前が
        // ずれたら、tools/bundle のテストで分かる (docs/design.md の「後から読む画面」)
        chunkFileNames({ isDynamicEntry, name }) {
          const shared = SHARED_CHUNKS[name] ?? 'shared-screens';
          return `assets/${isDynamicEntry ? '[name]' : shared}-[hash].js`;
        },
        // 紹介のページだけで使うものは 1 つの場所に集め、下の globIgnores で端末に置かない
        assetFileNames: ({ originalFileNames }) =>
          originalFileNames.length > 0 &&
          originalFileNames.every((name) => name.startsWith('about/'))
            ? 'about/[name]-[hash][extname]'
            : 'assets/[name]-[hash][extname]',
      },
    },
  },
  server: {
    proxy: { '/api': 'http://localhost:8787' },
  },
  plugins: [
    react(),
    {
      name: 'remember-out-dir',
      configResolved: (config) => {
        outDir = resolve(config.root, config.build.outDir);
      },
    },
    pdfRoom(),
    VitePWA({
      // 登録と更新は src/app/service-worker.ts が受け持つ
      injectRegister: false,
      registerType: 'prompt',
      // プラグインに作らせると、下の integrity が付かない。public/ に置いて <link> で読む
      manifest: false,
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}', 'assets/pdf-files-*.bin'],
        // アプリでは使わないので、端末に置かない
        globIgnores: ['about/**'],
        // PDF を描く部屋のコードと、まとめたファイル。どちらも 3 MB ほど
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        navigateFallback: '/index.html',
        // API の応答は端末に置かない。runtimeCaching を足さないこと
        navigateFallbackDenylist: [/^\/api(?:[/?]|$)/, /^\/licenses\//, /^\/about(?:[/?]|$)/],
        cleanupOutdatedCaches: true,
        manifestTransforms: [
          (entries) => ({
            manifest: entries.map((entry) => ({
              ...entry,
              // 配り直しの途中は、新しい版のファイルの代わりに前の版や index.html が
              // 200 で返ることがある。中身が合わなければ、前の版のまま次の機会を待つ
              integrity: `sha256-${sha256(readFileSync(resolve(outDir, entry.url))).digest('base64')}`,
              // 端末に置いた画面は、置いたときのヘッダで動く。CSP だけを変えたときも
              // 新しい版として配り直されるよう、ヘッダの中身を版に混ぜる
              ...(entry.url === 'index.html' && {
                revision: sha256(entry.revision ?? '', headers).digest('hex'),
              }),
            })),
          }),
        ],
      },
    }),
    pushScript(),
  ],
});
