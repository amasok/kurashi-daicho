import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

let outDir: string;

const headers = readFileSync(new URL('./public/_headers', import.meta.url));

function sha256(...parts: (string | Buffer)[]) {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash;
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(process.env.APP_VERSION ?? 'dev'),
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
    VitePWA({
      // 登録と更新は src/app/service-worker.ts が受け持つ
      injectRegister: false,
      registerType: 'prompt',
      // プラグインに作らせると、下の integrity が付かない。public/ に置いて <link> で読む
      manifest: false,
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        navigateFallback: '/index.html',
        // API の応答は端末に置かない。runtimeCaching を足さないこと
        navigateFallbackDenylist: [/^\/api(?:[/?]|$)/],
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
  ],
});
