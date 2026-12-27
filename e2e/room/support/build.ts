import { build } from 'vite';

const web = new URL('../../../apps/web/', import.meta.url).pathname;

/** 本物のビルドに試しの頁を足したもの。配る dist とは別の所に置く */
export const BUILT = new URL('../../../node_modules/.cache/pdf-room/', import.meta.url).pathname;

export default async function buildApp() {
  await build({
    root: web,
    configFile: `${web}vite.config.ts`,
    logLevel: 'warn',
    build: {
      outDir: BUILT,
      emptyOutDir: true,
      chunkSizeWarningLimit: 1000,
      rolldownOptions: {
        input: { index: `${web}index.html`, 'pdf-page': `${web}test/support/pdf-page.tsx` },
        // 試しの頁が外へ出すもの (pdfPage) を残す
        preserveEntrySignatures: 'strict',
      },
    },
  });
}
