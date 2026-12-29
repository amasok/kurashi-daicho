import { readFileSync } from 'node:fs';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      // 本物の D1 と R2 にはつながない
      remoteBindings: false,
      miniflare: {
        // テストから外には出ない。片付けのたびに、レートを取りに行くため
        outboundService: () => new Response(null, { status: 503 }),
        bindings: {
          MIGRATIONS: await readD1Migrations(new URL('./migrations', import.meta.url).pathname),
          // D1 を戻す手順の SQL を、文書のとおりに確かめる
          RELEASE_DOC: String(
            readFileSync(new URL('../../docs/release.md', import.meta.url).pathname),
          ),
        },
      },
    })),
  ],
  test: {
    name: 'worker',
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/support/setup.ts'],
    // 混んだ CI では、要求を何度も送るテストが 5 秒を超える
    testTimeout: 20_000,
  },
});
