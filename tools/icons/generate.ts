// apps/web/public/icon.svg から、PNG のアイコンを作る。使い方: npm run icons
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const publicDir = new URL('../../apps/web/public/', import.meta.url);
const svg = await readFile(new URL('icon.svg', publicDir), 'utf8');
// OS が角を切り抜くアイコンは、角まで塗る
const fullBleed = svg.replace(' rx="96"', '');
if (fullBleed === svg) throw new Error('icon.svg の角丸が見つかりません');

const icons = [
  { file: 'icon-192.png', size: 192, source: svg },
  { file: 'icon-512.png', size: 512, source: svg },
  { file: 'icon-maskable-512.png', size: 512, source: fullBleed },
  { file: 'apple-touch-icon.png', size: 180, source: fullBleed },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const { file, size, source } of icons) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>body{margin:0}svg{display:block}</style>${source}`);
    await page.screenshot({ path: fileURLToPath(new URL(file, publicDir)), omitBackground: true });
  }
} finally {
  await browser.close();
}
