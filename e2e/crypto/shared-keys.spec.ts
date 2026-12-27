import { expect, test } from '@playwright/test';
import { build } from 'vite';
import { SHARED_EXPECTED } from '../../packages/crypto/src/shared-known-values.ts';
import { type RecordingServer, start } from '../room/support/server.ts';
import type { sharedPage } from './support/shared-page.ts';

// 段 5-5 で足した鍵の形。ブラウザごとに WebCrypto の作りが違う

declare global {
  interface Window {
    sharedPage: typeof sharedPage;
  }
}

let app: RecordingServer;

test.beforeAll(async () => {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    build: {
      write: false,
      lib: {
        entry: new URL('support/shared-page.ts', import.meta.url).pathname,
        formats: ['es'],
      },
    },
  });
  const outputs = [result].flat().flatMap((bundle) => ('output' in bundle ? bundle.output : []));
  const script = outputs.find((output) => output.type === 'chunk');
  if (!script) throw new Error('ビルドがない');
  app = await start(
    {},
    {
      '/': ['text/html', '<!doctype html><title>鍵</title>'],
      '/page.js': ['text/javascript', script.code],
    },
  );
});
test.afterAll(async () => {
  await app.stop();
});
test.beforeEach(async ({ page }) => {
  await page.goto(app.url);
  await page.evaluate(async (path) => {
    ({ sharedPage: window.sharedPage } = (await import(path)) as Pick<Window, 'sharedPage'>);
  }, '/page.js');
});

test('別の実装で作った包み・招待・控え・名簿をすべて開ける', async ({ page }) => {
  expect(await page.evaluate(() => window.sharedPage.openSharedKnownValues())).toEqual(
    SHARED_EXPECTED,
  );
});

test('包みから戻した秘密鍵で、名前の招待と名簿を受け渡せる', async ({ page }) => {
  expect(await page.evaluate(() => window.sharedPage.deliver())).toEqual({
    invite: {
      household: 'みどり荘',
      manager: { name: 'あおい', term: 1 },
      role: 'view',
      expiresAt: 2000,
    },
    expired: 'expired',
    isRosterSame: true,
  });
});

test('共有と自分だけの包みの取り違えと、曲線にない点を断る', async ({ page }) => {
  expect(await page.evaluate(() => window.sharedPage.refuse())).toEqual({
    sharedAsOwn: 'decryption-failed',
    ownAsShared: 'decryption-failed',
    inviteOffCurve: 'invalid-input',
    rosterOffCurve: 'invalid-input',
  });
});
