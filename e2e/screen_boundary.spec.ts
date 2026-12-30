// 描く途中で例外が出たとき。細工した記録の代わりに、画面が使う関数を失敗させる。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, row, sent, startNew, tab, title } from './support/library.ts';

const SECRET = '例外に入った中身';

type Mended = Window & { mend?: () => void };

/** 金額の文を作れなくする */
const breakAmounts = (page: Page) =>
  page.evaluate((secret) => {
    const before = Object.getOwnPropertyDescriptor(Number.prototype, 'toLocaleString') ?? {};
    Number.prototype.toLocaleString = () => {
      throw new Error(secret);
    };
    (window as Mended).mend = () => {
      Object.defineProperty(Number.prototype, 'toLocaleString', before);
    };
  }, SECRET);

/** 渡した名前を調べられなくする。`product` は LibraryScreens、`/settings` は下のメニューが、描くときに調べる */
const breakLookup = (page: Page, how: 'includes' | 'startsWith', key: string) =>
  page.evaluate(
    ([secret, name, broken]) => {
      const place = name === 'includes' ? Array.prototype : String.prototype;
      const before = Object.getOwnPropertyDescriptor(place, name) ?? {};
      const works = before.value as (...given: unknown[]) => unknown;
      Object.defineProperty(place, name, {
        ...before,
        value(this: unknown, ...given: unknown[]) {
          if (given.includes(broken)) throw new Error(secret);
          return works.apply(this, given);
        },
      });
      (window as Mended).mend = () => {
        Object.defineProperty(place, name, before);
      };
    },
    [SECRET, how, key] as const,
  );

const mend = (page: Page) =>
  page.evaluate(() => {
    (window as Mended).mend?.();
  });

test('描けない画面があっても、ほかへ移るか読み直せて、中身を console に出さない', async ({
  page,
}) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(90_000);
  const logs: string[] = [];
  page.on('console', (message) => logs.push(message.text()));
  page.on('pageerror', ({ message }) => logs.push(message));
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-480@example.com');
  await tab(page, '一覧').click();
  await startNew(page, '契約');
  await fill(page, { 名前: '動画の契約', 金額: '1200' });
  await page.getByRole('radio', { name: '毎月' }).check();
  await pressReady(page, '保存する');
  await sent(page);
  await button(page, '戻る').click();

  await test.step('お金だけを描けない', async () => {
    await breakAmounts(page);
    await tab(page, 'お金').click();
    await expect(title(page, 'この画面を開けませんでした')).toBeFocused();
    await expect(page.getByText('記録は消えていません')).toBeVisible();
    await expect(page.locator('main')).toHaveCount(1);
    await fits(page);
    await mend(page);
    await tab(page, '一覧').click();
    await expect(row(page, '動画の契約')).toBeVisible();
    await tab(page, 'お金').click();
    await expect(title(page, 'お金')).toBeVisible();
  });

  await test.step('記録の画面のすべてを描けない', async () => {
    await tab(page, '一覧').click();
    await breakLookup(page, 'includes', 'product');
    await row(page, '動画の契約').click();
    await expect(title(page, '記録の画面を開けませんでした')).toBeVisible();
    // 設定の画面も同じ名前を調べるので、先に直す
    await mend(page);
    await tab(page, '設定').click();
    await expect(title(page, '設定')).toBeVisible();
  });

  await test.step('アプリのすべてを描けない', async () => {
    await breakLookup(page, 'startsWith', '/settings');
    // 後から届いた知らせで、押す前に描き直していることもある
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.tabs a')?.click();
    });
    await expect(title(page, 'アプリを開けませんでした')).toBeVisible();
    await fits(page);
    await button(page, '読み直す').click();
    await tab(page, '一覧').click();
    await expect(row(page, '動画の契約')).toBeVisible();
  });

  expect(logs.filter((line) => line.includes(SECRET))).toEqual([]);
});
