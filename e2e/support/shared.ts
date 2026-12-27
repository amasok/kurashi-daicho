// 共有の保管庫を使う人。名前は架空のもの
import { type Browser, expect, type Page } from '@playwright/test';
import { heading, press, signUp } from './identity.ts';
import { button, fill, title } from './library.ts';

export interface Person {
  readonly page: Page;
  readonly recoveryKey: string;
  /** 最後に使った、ログイン用のコード */
  readonly code: string;
  /** 画面で起きたエラー。つながらない間の、通信の失敗は数えない */
  readonly errors: string[];
}

export async function person(browser: Browser, email: string): Promise<Person> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const account = await signUp(page, email);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('ERR_INTERNET_DISCONNECTED')) {
      errors.push(message.text());
    }
  });
  return { page, errors, ...account };
}

export async function openKeys({ page, recoveryKey }: Person) {
  await expect(heading(page, '先に、鍵を開いてください')).toBeVisible();
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await button(page, '開く').click();
}

export async function create(owner: Person, name: string) {
  const { page } = owner;
  await page.goto('/settings');
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await fill(page, { 保管庫の名前: name, あなたの名前: 'あおい' });
  await button(page, '作る').click();
  await openKeys(owner);
  await expect(title(page, `${name}の保管庫`)).toBeVisible();
}
