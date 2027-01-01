// Worker を大きくしすぎないこと。大きいほど起動の CPU 時間が延び、Cloudflare に断られやすくなる
// (docs/architecture.md の「起動の CPU 時間」)
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';

/** 縮めた後の大きさの上限 (KB)。超えたら、増えたものが要るかを先に考え、要るときだけ上げる */
const LIMIT = 1_500;

let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'kurashi-worker-'));
  // 画面を build していなくても測れるように、空のフォルダを渡す
  const assets = join(directory, 'assets');
  await mkdir(assets);
  // 束ねるだけで、どこにも出さない
  await promisify(execFile)(
    'npx',
    ['wrangler', 'deploy', '--dry-run', '--outdir', join(directory, 'out'), '--assets', assets],
    {
      cwd: fileURLToPath(new URL('../../apps/worker', import.meta.url)),
      env: { ...process.env, NODE_ENV: 'production', WRANGLER_SEND_METRICS: 'false' },
    },
  );
}, 120_000);

afterAll(async () => {
  await rm(directory, { recursive: true });
});

it(`Worker は ${String(LIMIT)} KB まで`, async () => {
  const { size } = await stat(join(directory, 'out', 'index.js'));
  expect(size / 1000).toBeLessThanOrEqual(LIMIT);
  // 束ねた先を取り違えて、小さいものを測っていないか
  expect(size / 1000).toBeGreaterThan(LIMIT / 2);
});
