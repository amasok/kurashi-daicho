// 金額を隠しているときの欄。選んだ所の扱いがブラウザで違うので、3 つのブラウザで試す
import { expect, type Page, test } from '@playwright/test';
import { build } from 'vite';

const ENTRY = new URL('../../apps/web/test/support/amount-page.tsx', import.meta.url).pathname;
let script = '';

test.beforeAll(async () => {
  const built = await build({
    configFile: false,
    logLevel: 'warn',
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, lib: { entry: ENTRY, formats: ['iife'], name: 'amountPage' } },
  });
  const bundle = Array.isArray(built) ? built[0] : built;
  const [file] = bundle && 'output' in bundle ? bundle.output : [];
  script = file?.code ?? '';
});

const field = (page: Page) => page.getByLabel('金額');

test.beforeEach(async ({ page }) => {
  await page.setContent('<!doctype html><title>試し</title>');
  await page.addScriptTag({ content: script });
  await expect(field(page)).toHaveValue('•••円');
});

for (const [how, enter] of [
  ['押して', (page: Page) => field(page).click()],
  ['キーボードで', (page: Page) => field(page).focus()],
] as const) {
  test(`隠した欄に${how}入ると見え、打つと置き換わり、離れても見える`, async ({ page }) => {
    await enter(page);
    await expect(field(page)).toHaveValue('734519');
    await page.keyboard.type('862947');
    await expect(page.getByRole('status')).toHaveText('862947');
    await field(page).blur();
    await expect(field(page)).toHaveValue('862947');
    // もう見えている欄は、いつもどおり、続けて打てる
    await field(page).click();
    await page.keyboard.press('End');
    await page.keyboard.type('1');
    await expect(page.getByRole('status')).toHaveText('8629471');
  });
}

test('隠す前に触れた欄も、隠したら見えなくなる', async ({ page }) => {
  const toggle = page.getByRole('button', { name: '切り替える' });
  await toggle.click();
  await field(page).click();
  await toggle.focus();
  await expect(field(page)).toHaveValue('734519');
  await toggle.click();
  await expect(field(page)).toHaveValue('•••円');
});
