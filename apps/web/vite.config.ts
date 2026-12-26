import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const headers = readFileSync(new URL('./public/_headers', import.meta.url));

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(process.env.APP_VERSION ?? 'dev'),
  },
  server: {
    proxy: { '/api': 'http://localhost:8787' },
  },
  plugins: [
    react(),
    VitePWA({
      // 登録と更新は src/app/service-worker.ts が受け持つ
      injectRegister: false,
      registerType: 'prompt',
      manifest: {
        id: '/',
        name: 'トリセツ',
        short_name: 'トリセツ',
        description: '家にある製品の説明書と保証書を、暗号化してしまっておくアプリ',
        lang: 'ja',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: '#1d2f8a',
        background_color: '#ffffff',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png}'],
        navigateFallback: '/index.html',
        // API の応答は端末に置かない。runtimeCaching を足さないこと
        navigateFallbackDenylist: [/^\/api(?:\/|$)/],
        cleanupOutdatedCaches: true,
        // 端末に置いた画面は、置いたときのヘッダで動く。CSP だけを変えたときも
        // 新しい版として配り直されるよう、ヘッダの中身を版に混ぜる
        manifestTransforms: [
          (entries) => ({
            manifest: entries.map((entry) =>
              entry.url === 'index.html'
                ? {
                    ...entry,
                    revision: createHash('sha256')
                      .update(entry.revision ?? '')
                      .update(headers)
                      .digest('hex'),
                  }
                : entry,
            ),
          }),
        ],
      },
    }),
  ],
});
