import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const repository = fileURLToPath(new URL('../..', import.meta.url));

interface Manifest {
  name: string;
  short_name: string;
  theme_color: string;
  icons: { src: string; sizes: string; purpose?: string }[];
}

let builds: string;
const envFor = (environment: string) => {
  const env = { ...process.env, DEPLOY_ENVIRONMENT: environment };
  // Vitest が決めた値を、build に渡さない
  return { ...env, NODE_ENV: 'production' };
};
const check = (dist: string, environment: string) =>
  run('node', ['tools/deploy/check-look.ts', join(builds, dist)], {
    cwd: repository,
    env: envFor(environment),
  });

beforeAll(async () => {
  builds = await mkdtemp(join(tmpdir(), 'torisetsu-look-'));
  await Promise.all(
    // 渡さないときは、空の値と同じ
    [
      ['production', 'production'],
      ['development', 'development'],
      ['unset', ''],
    ].map(([name = '', environment = '']) =>
      run('npx', ['vite', 'build', 'apps/web', '--outDir', join(builds, name), '--bypass-lock'], {
        cwd: repository,
        env: envFor(environment),
      }),
    ),
  );
}, 120_000);

afterAll(async () => {
  await rm(builds, { recursive: true });
});

describe.each([
  { dist: 'production', name: 'くらし台帳', theme: '#1d2f8a', other: 'icon-dev' },
  { dist: 'development', name: 'くらし台帳（開発）', theme: '#ffd02e', other: 'icon-192' },
  { dist: 'unset', name: 'くらし台帳（開発）', theme: '#ffd02e', other: 'icon-192' },
])('$dist の build', ({ dist, name, theme, other }) => {
  const read = (file: string) => readFile(join(builds, dist, file), 'utf8');

  it('名前と色がそろっている', async () => {
    const html = await read('index.html');
    expect(html).toContain(`<title>${name}</title>`);
    expect(html).toContain(`<meta name="apple-mobile-web-app-title" content="${name}" />`);
    expect(html).toContain(`<meta name="theme-color" content="${theme}" />`);
    expect(html).not.toContain('%');
    const manifest = JSON.parse(await read('manifest.webmanifest')) as Manifest;
    expect(manifest).toMatchObject({ name, short_name: name, theme_color: theme });

    const [script = ''] = /assets\/index-[^"]+\.js/.exec(html) ?? [];
    expect((await read(script)).includes('（開発）')).toBe(name.includes('（開発）'));
  });

  it('紹介のページも同じ名前と色で、スクリプトがなく、端末に置くものに入らない', async () => {
    const [html, worker] = await Promise.all([read('about/index.html'), read('sw.js')]);
    expect(html).toContain(`<title>${name}で`);
    expect(html).toContain(`<meta property="og:title" content="${name}で`);
    expect(html).toContain(`<meta name="theme-color" content="${theme}" />`);
    // CSP に断られるもの
    expect(html).not.toMatch(/%[A-Z_]+%|<script|<style|\sstyle=|data:/);
    expect(worker).not.toContain('"about/');
  });

  it('通知を出すところが sw.js の先頭に入り、そのアイコンもある', async () => {
    const [worker, push] = await Promise.all([
      read('sw.js'),
      readFile(join(repository, 'apps/web/public/push.js'), 'utf8'),
    ]);
    const [before, after, ...others] = worker.split(push);
    expect([before, others]).toEqual(['(() => {\n', []]);
    expect(after).toMatch(/^\}\)\(\);\n/);
    // 文を作るところが、その後に入る。失敗しても、続きを止めない
    const [compose = '', ...rest] = (after ?? '').slice('})();\n'.length).split('} catch {}\n');
    expect(rest.length).toBeGreaterThan(0);
    expect(compose).toMatch(/^try \{\n/);
    expect(compose).toMatch(/composeNotice/);
    expect(compose).not.toMatch(/readwrite|precacheAndRoute|import\.meta|\bimport\(/);
    expect(rest.join('')).toContain('precacheAndRoute');
    const [, icon = ''] = /icon: '\/([^']+)'/.exec(push) ?? [];
    expect(await readdir(join(builds, dist))).toContain(icon);
  });

  it('その環境のアイコンだけが、書いてある大きさで入っている', async () => {
    const files = await readdir(join(builds, dist));
    expect(files.filter((file) => file.startsWith(other))).toEqual([]);
    const { icons } = JSON.parse(await read('manifest.webmanifest')) as Manifest;
    expect(icons.map(({ purpose }) => purpose)).toEqual([undefined, undefined, 'maskable']);
    expect(files.filter((file) => /^icon-.*\.png$/.test(file)).sort()).toEqual(
      icons.map(({ src }) => src.slice(1)).sort(),
    );
    const sizes = [
      ...icons.map(({ src, sizes }) => [src, sizes] as const),
      ['apple-touch-icon.png', '180x180'] as const,
    ];
    for (const [file, size] of sizes) {
      const png = await readFile(join(builds, dist, file));
      expect(`${String(png.readUInt32BE(16))}x${String(png.readUInt32BE(20))}`).toBe(size);
    }
    // どれも、端末に置くものに入っている
    const worker = await read('sw.js');
    for (const file of [...sizes.map(([src]) => src.replace(/^\//, '')), 'icon.svg'])
      expect(worker).toContain(`"${file}"`);
  });
});

it('環境が違っても、マニフェストの違いは名前・色・アイコンの場所だけ', async () => {
  const [production, development] = await Promise.all(
    ['production', 'development'].map(async (dist) => {
      const text = await readFile(join(builds, dist, 'manifest.webmanifest'), 'utf8');
      const manifest = JSON.parse(text) as Manifest;
      const icons = manifest.icons.map((icon) => ({ ...icon, src: '' }));
      return { ...manifest, name: '', short_name: '', theme_color: '', icons };
    }),
  );
  expect(development).toEqual(production);
});

describe('出す前の確かめ', () => {
  it('出す先と同じ見た目なら通す', async () => {
    await check('production', 'production');
    await check('development', 'development');
  });

  it.each([
    ['development', 'production'],
    ['production', 'development'],
    ['unset', 'production'],
    ['production', ''],
  ])('%s の build を「%s」には出さない', async (dist, environment) => {
    await expect(check(dist, environment)).rejects.toThrow();
  });
});
