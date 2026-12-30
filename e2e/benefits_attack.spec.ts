// 「優待を入れる / 配当だけ」の置き場所を壊しにいく。本物の IndexedDB で確かめる。中身は架空のもの
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { build } from 'vite';
import type { LibraryStore } from '../apps/web/src/contexts/library/application/ports.ts';

const ORIGIN = 'http://parts.test';
let part = '';

test.beforeAll(async () => {
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: fileURLToPath(
          new URL(
            '../apps/web/src/contexts/library/infrastructure/library-store.ts',
            import.meta.url,
          ),
        ),
        formats: ['iife'],
        name: 'part',
      },
    },
  });
  const [result] = [built].flat();
  if (!result || !('output' in result)) throw new Error('組み立てられない');
  part = `${result.output[0].code};window.parts = part;`;
});

test('前の版の行には選んだものがなく、後から選んだ「配当だけ」は、行が増えても残る', async ({
  page,
}) => {
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>parts</title>' }),
  );
  await page.goto(ORIGIN);
  await page.addScriptTag({ content: part });
  const seen = await page.evaluate(async () => {
    const store = (
      window as unknown as { parts: { libraryStore: () => LibraryStore } }
    ).parts.libraryStore();
    await store.admit('hanako', ['b-vault']);
    const old = await store.preferences('hanako');
    await store.keepPreferences('hanako', { countsBenefits: false, stacksBenefits: false });
    await store.admit('hanako', ['a-vault', 'b-vault']);
    const kept = await store.preferences('hanako');
    return { old, kept };
  });
  expect(seen.old).not.toHaveProperty('countsBenefits');
  expect(seen.old).not.toHaveProperty('stacksBenefits');
  expect(seen.kept).toMatchObject({ countsBenefits: false, stacksBenefits: false });
});
