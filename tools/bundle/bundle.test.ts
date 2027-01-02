// 最初に読む JS を大きくしないことと、後から読む分も端末に置くこと (docs/design.md の「後から読む画面」)
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { RELEASE_NOTES } from '../../apps/web/src/app/release-notes.ts';

/**
 * 縮めた後の大きさの上限 (KB)。超えたら、増えたものを後から読めないかを先に考え、
 * 要るものだと分かったときだけ、ここを上げる
 */
const LIMITS = {
  /** 最初に読む分。起動・ログイン・期限・一覧と、端末と送信の仕組み */
  index: 1_120,
  /** 記録を見る・直す画面 */
  'record-screens': 190,
  /** 写真と書類を足す画面 */
  'photo-form': 20,
  /** 記録を見る・直す画面と、写真と書類を足す画面の両方で使うもの */
  'photo-parts': 8,
  /** お金 (支払い・資産・配当) */
  'money-screens': 95,
  /** 記録を見る・直す画面と、お金の両方で使うもの */
  'shared-screens': 106,
  /** 設定から先 */
  'settings-screens': 145,
  /** オーナーが替わることの画面 (譲る・引き継ぐ) */
  'owner-screens': 20,
  /** 設定から先と、オーナーが替わることの画面の両方で使うもの */
  'household-parts': 20,
  /** ドルの相場の、これまでの分。ドル建てのものがあるときだけ読む */
  'usd-history': 40,
};

let dist: string;
/** 名前 (ハッシュを除く) → ファイル */
let scripts: Map<string, string>;
/** 名前の一覧。同じ名前が 2 つあれば、2 つとも入る */
let names: string[];

beforeAll(async () => {
  dist = await mkdtemp(join(tmpdir(), 'kurashi-bundle-'));
  await promisify(execFile)(
    'npx',
    ['vite', 'build', 'apps/web', '--outDir', dist, '--bypass-lock'],
    // vitest が入れる NODE_ENV=test のままだと、React が開発用になる
    {
      cwd: fileURLToPath(new URL('../..', import.meta.url)),
      env: { ...process.env, NODE_ENV: 'production' },
    },
  );
  const files = await readdir(join(dist, 'assets'));
  const found = files
    // PDF を描く部屋は、PDF を開いたときに、アプリが読んで渡す
    .filter((name) => name.endsWith('.js') && !name.startsWith('pdf-room-'))
    .map((name) => [name.replace(/-.{8}\.js$/, ''), name] as const);
  names = found.map(([name]) => name);
  scripts = new Map(found);
}, 120_000);

afterAll(async () => {
  await rm(dist, { recursive: true });
});

it('画面のコードは、決めた塊だけに分かれている', () => {
  // 名前で見るだけだと、同じ名前の塊が 2 つできても分からない
  expect(names.sort()).toEqual(Object.keys(LIMITS).sort());
});

it('最初に読む JS は、1 つだけ', async () => {
  const html = await readFile(join(dist, 'index.html'), 'utf8');
  expect(html.match(/[\w/-]+\.js/g)).toEqual([`/assets/${scripts.get('index') ?? ''}`]);
});

it('「新しくなったこと」の文は、設定の塊だけに入れる', async () => {
  const text = RELEASE_NOTES.at(-1)?.added?.[0] ?? '';
  expect(text).not.toBe('');
  const holders = await Promise.all(
    [...scripts].map(async ([name, file]) =>
      (await readFile(join(dist, 'assets', file), 'utf8')).includes(text) ? [name] : [],
    ),
  );
  expect(holders.flat()).toEqual(['settings-screens']);
});

it.each(Object.entries(LIMITS))('%s は %i KB まで', async (name, limit) => {
  const { size } = await stat(join(dist, 'assets', scripts.get(name) ?? ''));
  expect(size / 1000).toBeLessThanOrEqual(limit);
});

it('後から読む分も、Service Worker が端末に置く', async () => {
  const worker = await readFile(join(dist, 'sw.js'), 'utf8');
  for (const file of await readdir(join(dist, 'assets'))) {
    expect(worker).toContain(`assets/${file}`);
  }
});
