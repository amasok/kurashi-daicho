import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { Page } from '@playwright/test';
import type { pdfPage } from '../../../apps/web/test/support/pdf-page.tsx';
import { BUILT } from './build.ts';
import { readHeaders, type RecordingServer, start } from './server.ts';

declare global {
  interface Window {
    pdfPage: typeof pdfPage;
  }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

type Change = (path: string, content: Buffer) => Buffer;

/** ビルドしたものを、ビルドが書いたヘッダで配る。API はない */
export function startBuiltApp(change: Change = (_, content) => content): Promise<RecordingServer> {
  const paths = readdirSync(BUILT, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(BUILT.length - 1));
  const files = Object.fromEntries(
    paths.map((path) => {
      const type = TYPES[extname(path)] ?? 'application/octet-stream';
      return [path, [type, change(path, readFileSync(join(BUILT, path)))] as const];
    }),
  );
  const index = files['/index.html'];
  if (!index) throw new Error('ビルドがない');
  const headers = change('/_headers', readFileSync(join(BUILT, '_headers'))).toString();
  return start(readHeaders(headers), { ...files, '/': index });
}

/** 部屋のコードだけを替えて配る。PDF.js が、中から乗っ取られた形 */
export function startHijackedApp(code: string): Promise<RecordingServer> {
  const integrity = (content: string | Buffer) =>
    `sha256-${createHash('sha256').update(content).digest('base64')}`;
  const isRoom = (path: string) => path.includes('/pdf-room-');
  const name = readdirSync(join(BUILT, 'assets')).find((one) => isRoom(`/${one}`)) ?? '';
  const original = integrity(readFileSync(join(BUILT, 'assets', name)));
  return startBuiltApp((path, content) => {
    if (isRoom(path)) return Buffer.from(code);
    if (path !== '/_headers' && !path.endsWith('.js')) return content;
    return Buffer.from(content.toString().replaceAll(original, integrity(code)));
  });
}

const entry = (extension: string) =>
  `/assets/${readdirSync(join(BUILT, 'assets')).find((name) => name.startsWith('pdf-page-') && name.endsWith(extension)) ?? ''}`;

/** アプリの画面に、試しの頁を読み込む */
export async function loadPdfPage(page: Page): Promise<void> {
  await page.evaluate(
    async ([script, style]) => {
      const link = document.createElement('link');
      Object.assign(link, { rel: 'stylesheet', href: style });
      document.head.append(link);
      ({ pdfPage: window.pdfPage } = (await import(script)) as Pick<Window, 'pdfPage'>);
    },
    [entry('.js'), entry('.css')] as const,
  );
}
