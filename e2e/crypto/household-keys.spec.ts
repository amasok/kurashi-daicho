import { expect, test } from '@playwright/test';
import { EXPECTED } from '../../packages/crypto/src/household-known-values.ts';
import type { RecordingServer } from '../room/support/server.ts';
import type { cryptoPage } from './support/page.ts';
import { startCryptoPage } from './support/serve.ts';

// 共有の保管庫の鍵の操作。鍵の組の書き出し方と読み方は、ブラウザごとに作りが違う

declare global {
  interface Window {
    cryptoPage: typeof cryptoPage;
  }
}

let app: RecordingServer;

test.beforeAll(async () => {
  app = await startCryptoPage();
});
test.afterAll(async () => {
  await app.stop();
});
test.beforeEach(async ({ page }) => {
  await page.goto(app.url);
  await page.evaluate(async (path) => {
    ({ cryptoPage: window.cryptoPage } = (await import(path)) as Pick<Window, 'cryptoPage'>);
  }, '/page.js');
});

test('別の実装で作った包み・招待・申し込み・控え・伝言をすべて開ける', async ({ page }) => {
  expect(await page.evaluate(() => window.cryptoPage.openKnownValues())).toEqual(EXPECTED);
});

test('鍵の組を作り、包みから戻して、受け渡しに使える', async ({ page }) => {
  // 先頭が 0 の秘密鍵 (256 回に 1 回) も通るように、何度も作る
  expect(await page.evaluate(() => window.cryptoPage.createMany(500))).toBe(500);
});

test('端末に置いて読み直しても使え、取り出せない', async ({ page }) => {
  expect(await page.evaluate(() => window.cryptoPage.keepKeyPair())).toEqual({
    isReceived: true,
    extractable: false,
    exported: false,
  });
});

test('公開鍵のすり替え、逆向きの包み、曲線にない点を断る', async ({ page }) => {
  expect(await page.evaluate(() => window.cryptoPage.refuse())).toEqual({
    swappedPublicKey: 'decryption-failed',
    reversed: 'decryption-failed',
    offCurve: 'invalid-input',
  });
});
