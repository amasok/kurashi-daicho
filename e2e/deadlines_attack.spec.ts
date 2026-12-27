// 前の道と、戻る・進むを壊しにいく。中身は架空のもの
import { expect, test } from '@playwright/test';
import { signUp } from './support/identity.ts';
import { add, row, tab, title } from './support/library.ts';

test('前の道と戻る・進むを混ぜても、画面とメニューと検索がそろう', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-125@example.com');
  await add(page, { 製品の名前: '架空の炊飯器' });
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));

  // 問い合わせと末尾の付いた前の道
  await page.goto('/disposed?from=bookmark#top');
  await expect(title(page, '一覧')).toBeVisible();
  await expect(page).toHaveURL('/list');
  await page.getByRole('searchbox').fill('炊飯');
  await row(page, '架空の炊飯器').click();
  await expect(tab(page, '一覧')).toHaveAttribute('aria-current', 'page');
  // 詳細から期限へ移ると、検索は終わる。戻ると詳細、もう一度戻ると一覧
  await tab(page, '期限').click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await page.goBack();
  await expect(title(page, '架空の炊飯器')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL('/list');
  await expect(tab(page, '一覧')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await page.goForward();
  await expect(tab(page, '一覧')).toHaveAttribute('aria-current', 'page');
  await page.goForward();
  await expect(page).toHaveURL('/');
  await expect(tab(page, '期限')).toHaveAttribute('aria-current', 'page');

  // 履歴に残った前の道へ、アプリの中で戻る
  await page.evaluate(() => {
    history.pushState(null, '', '/search');
    history.pushState(null, '', '/settings');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(title(page, '設定')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL('/list');
  await expect(title(page, '一覧')).toBeVisible();
  expect(errors).toEqual([]);
});
