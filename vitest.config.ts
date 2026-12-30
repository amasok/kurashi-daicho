import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'apps/worker',
      {
        test: {
          name: 'node',
          include: ['{tools,packages,apps/web/{src,test}}/**/*.test.ts'],
          exclude: ['**/node_modules/**', '**/*-property.test.ts'],
          testTimeout: 20_000,
        },
      },
      {
        test: {
          name: 'property',
          include: ['{tools,packages,apps/web/{src,test}}/**/*-property.test.ts'],
          setupFiles: ['tools/property/fixed.ts'],
          testTimeout: 60_000,
        },
      },
      // 暗号は端末とサーバーの両方で動かすので、Workers の実行環境でも同じテストを流す
      {
        plugins: [
          cloudflareTest({ remoteBindings: false, miniflare: { compatibilityDate: '2026-12-17' } }),
        ],
        test: { name: 'crypto-workers', include: ['packages/crypto/src/**/*.test.ts'] },
      },
    ],
  },
});
