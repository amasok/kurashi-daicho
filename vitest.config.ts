import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'apps/worker',
      {
        test: { name: 'node', include: ['{tools,packages,apps/web/src}/**/*.test.ts'] },
      },
    ],
  },
});
