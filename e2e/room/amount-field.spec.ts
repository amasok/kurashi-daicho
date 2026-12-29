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
    await expect(field(page)).toHaveValue('734,519');
    await page.keyboard.type('862947');
    await expect(page.getByRole('status')).toHaveText('862947');
    await field(page).blur();
    await expect(field(page)).toHaveValue('862,947');
    // もう見えている欄は、いつもどおり、続けて打てる
    await field(page).click();
    await page.keyboard.press('End');
    await page.keyboard.type('1');
    await expect(page.getByRole('status')).toHaveText('8629471');
    await expect(field(page)).toHaveValue('8,629,471');
  });
}

test('隠す前に触れた欄も、隠したら見えなくなる', async ({ page }) => {
  const toggle = page.getByRole('button', { name: '切り替える' });
  await toggle.click();
  await field(page).click();
  await toggle.focus();
  await expect(field(page)).toHaveValue('734,519');
  await toggle.click();
  await expect(field(page)).toHaveValue('•••円');
});

test.describe('3 桁ごとのカンマ', () => {
  const stored = (page: Page) => page.getByRole('status');
  const caret = (page: Page) =>
    field(page).evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]);
  const putCaret = (page: Page, at: number, end = at) =>
    field(page).evaluate(
      (input: HTMLInputElement, [from, to]) => {
        input.setSelectionRange(from, to);
      },
      [at, end] as const,
    );
  const seen = async (page: Page, text: string, at: number, value = text.replaceAll(',', '')) => {
    await expect(field(page)).toHaveValue(text);
    expect(await caret(page)).toEqual([at, at]);
    await expect(stored(page)).toHaveText(value);
  };

  test.beforeEach(async ({ page }) => {
    await page.getByRole('button', { name: '切り替える' }).click();
    await expect(field(page)).toHaveValue('734,519');
    await field(page).click();
  });

  test('打っている途中も付き、小数点の直後と小数の桁はそのまま残る', async ({ page }) => {
    await field(page).fill('');
    await page.keyboard.type('1234567');
    await seen(page, '1,234,567', 9);
    await page.keyboard.type('.');
    await seen(page, '1,234,567.', 10);
    await page.keyboard.type('8901');
    await seen(page, '1,234,567.8901', 14);
    await field(page).fill('');
    await expect(stored(page)).toHaveText('');
  });

  test('途中に足しても消しても、カーソルは打った所に残る', async ({ page }) => {
    await putCaret(page, 2);
    await page.keyboard.type('89');
    await seen(page, '73,894,519', 5);
    await page.keyboard.press('Backspace');
    await seen(page, '7,384,519', 4);
    await page.keyboard.press('Delete');
    await seen(page, '738,519', 3);
    // 自分で打ったカンマは、値にもカーソルにも残らない
    await page.keyboard.type(',');
    await seen(page, '738,519', 3);
  });

  test('カンマの隣で消すと、カンマではなく数字が消える', async ({ page }) => {
    await putCaret(page, 4);
    await page.keyboard.press('Backspace');
    await seen(page, '73,519', 2);
    await page.keyboard.press('Delete');
    await seen(page, '7,319', 3);
  });

  test('選んだ所を置き換えられる。読めない文字は残り、直せばカンマが戻る', async ({ page }) => {
    await putCaret(page, 1, 5);
    await page.keyboard.type('2');
    await seen(page, '7,219', 3);
    await page.keyboard.type('x');
    await seen(page, '7,2x19', 4, '7,2x19');
    await page.keyboard.press('Backspace');
    await seen(page, '7,219', 3);
  });

  test('変換している間は書き換えず、決まったら 1 回だけ入る', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', '変換をまねる道具が Chromium にしかない');
    const keyboard = await page.context().newCDPSession(page);
    const compose = (text: string) =>
      keyboard.send('Input.imeSetComposition', {
        ...{ text, selectionStart: text.length, selectionEnd: text.length },
      });
    await field(page).fill('');
    for (const text of ['１', '１２', '１２３', '１２３４']) {
      await compose(text);
      await expect(field(page)).toHaveValue(text);
    }
    await expect(stored(page)).toHaveText('1234');
    await keyboard.send('Input.insertText', { text: '１２３４' });
    await seen(page, '1,234', 5);
    await putCaret(page, 1);
    await compose('５');
    await expect(field(page)).toHaveValue('1５,234');
    await keyboard.send('Input.insertText', { text: '５' });
    await seen(page, '15,234', 2);
  });

  test('元に戻すと、1 つ前の数に戻り、古い数字は混ざらない', async ({ page }) => {
    await putCaret(page, 1);
    await page.keyboard.type('86');
    await seen(page, '78,634,519', 4);
    await page.keyboard.press('ControlOrMeta+z');
    await seen(page, '7,834,519', 3);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(field(page)).toHaveValue('734,519');
    // もう戻すものがない
    await page.keyboard.press('ControlOrMeta+z');
    await expect(field(page)).toHaveValue('734,519');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await seen(page, '7,834,519', 3);
    await page.keyboard.type('2');
    await seen(page, '78,234,519', 4);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await seen(page, '78,234,519', 4);
  });

  test('メニューから元に戻しても、古い数字は混ざらない', async ({ page }) => {
    await field(page).press('End');
    await page.keyboard.type('86');
    await expect(field(page)).toHaveValue('73,451,986');
    const allowed = ['734,519', '7,345,198', '73,451,986'];
    for (let times = 0; times < 6; times += 1) {
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- メニューを押すのと同じ道を、ほかの方法では通れない
      await page.evaluate(() => document.execCommand('undo'));
      expect(allowed).toContain(await field(page).inputValue());
    }
  });
});
