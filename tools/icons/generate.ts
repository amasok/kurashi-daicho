// apps/web/public/<環境>/icon.svg から、PNG のアイコンを作る。使い方: npm run icons
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium } from '@playwright/test';

/** 開発の PNG は、本番と違う名前にする。名前が同じだと、絵が替わったことに気づかないブラウザがある */
const LOOKS = { production: 'icon', development: 'icon-dev' };

async function generate(browser: Browser, look: string, name: string) {
  const directory = new URL(`../../apps/web/public/${look}/`, import.meta.url);
  const svg = await readFile(new URL('icon.svg', directory), 'utf8');
  // OS が角を切り抜くアイコンは、角まで塗る
  const fullBleed = svg.replace(' rx="96"', '');
  if (fullBleed === svg) throw new Error(`${look} の icon.svg の角丸が見つかりません`);

  const icons = [
    { file: `${name}-192.png`, size: 192, source: svg },
    { file: `${name}-512.png`, size: 512, source: svg },
    { file: `${name}-maskable-512.png`, size: 512, source: fullBleed },
    { file: 'apple-touch-icon.png', size: 180, source: fullBleed },
  ];
  const page = await browser.newPage();
  for (const { file, size, source } of icons) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>body{margin:0}svg{display:block}</style>${source}`);
    await page.screenshot({ path: fileURLToPath(new URL(file, directory)), omitBackground: true });
  }
}

const browser = await chromium.launch();
try {
  for (const [look, name] of Object.entries(LOOKS)) await generate(browser, look, name);
} finally {
  await browser.close();
}
