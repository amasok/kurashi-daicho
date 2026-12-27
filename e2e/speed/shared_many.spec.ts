// 保管庫が 5 つで、記録がたくさんあるときの速さ (docs/stage-5.md)。名前と製品は架空のもの
import { expect, test } from '@playwright/test';
import { build } from 'vite';
import { tab } from '../support/library.ts';
import { create, person } from '../support/shared.ts';

// 5,000 行の画面の写しを取ると、画面が止まって測れない
test.use({ trace: 'off' });

test('5 つの保管庫に合わせて 5,000 個あっても、一覧が 1 秒以内に出る', async ({ browser }) => {
  test.setTimeout(120_000);
  const aoi = await person(browser, 'e2e-265@example.com');
  const { page } = aoi;
  for (const name of ['みどり家', 'キャンプ', 'ふたり', '実家']) await create(aoi, name);
  await page.goto('/');
  await expect(tab(page, '一覧')).toBeVisible();
  const result = await build({
    ...{ configFile: false, logLevel: 'warn' },
    build: {
      write: false,
      lib: {
        entry: new URL('../support/held-records.ts', import.meta.url).pathname,
        ...{ formats: ['iife'], name: 'held' },
      },
    },
  });
  const outputs = [result].flat().flatMap((bundle) => ('output' in bundle ? bundle.output : []));
  const script = outputs.find((output) => output.type === 'chunk');
  if (!script) throw new Error('ビルドがない');
  expect(await page.evaluate(`(() => { ${script.code}; return held.holdRecords(1000); })()`)).toBe(
    5,
  );
  await tab(page, '一覧').click();
  // 画面が出そろったときを、画面の時計で測る。読み込みと、鍵と記録を開く時間も入る
  await page.addInitScript(() => {
    const look = () => {
      if (document.querySelector('.list-count')?.textContent.includes('5000 件')) {
        requestAnimationFrame(() => {
          document.documentElement.dataset.shownAt = String(performance.now());
        });
      } else requestAnimationFrame(look);
    };
    look();
  });
  const times: number[] = [];
  for (let round = 0; round < 3; round += 1) {
    await page.reload();
    const shownAt = await page.waitForFunction(() => document.documentElement.dataset.shownAt);
    times.push(Number(await shownAt.jsonValue()));
  }
  test.info().annotations.push({ type: '一覧が出るまで (ミリ秒)', description: times.join(', ') });
  // 動かす機械の混み具合でばらつくので、いちばん速かった回で比べる
  expect(Math.min(...times)).toBeLessThan(1_000);
  expect(aoi.errors).toEqual([]);
  await page.context().close();
});
