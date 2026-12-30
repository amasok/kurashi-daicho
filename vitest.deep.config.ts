import { defineConfig } from 'vitest/config';

// 性質で確かめるテストだけを、種を変えて長く回す (`npm run test:deep`)
export default defineConfig({
  test: {
    name: 'deep',
    include: ['{tools,packages,apps/web/{src,test}}/**/*-property.test.ts'],
    setupFiles: ['tools/property/deep.ts'],
    testTimeout: 1_200_000,
  },
});
