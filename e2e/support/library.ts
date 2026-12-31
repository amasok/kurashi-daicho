import { readFile } from 'node:fs/promises';
import { type BrowserContext, expect, type Page } from '@playwright/test';
import { unzip } from '../../apps/web/test/support/zip.ts';
import { enterByEmail, unlockWithRecoveryKey } from './identity.ts';

export const PRODUCTS = '**/api/library/vaults/*/products**';
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
export const tab = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
export const row = (page: Page, name: string) => page.getByRole('link', { name });
export const title = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });

/** つながりを確かめ終わって、押せるようになってから押す */
export async function pressReady(page: Page, name: string): Promise<void> {
  await expect(button(page, name)).toHaveAttribute('aria-disabled', 'false');
  await button(page, name).click();
}

export async function fill(page: Page, fields: Record<string, string>): Promise<void> {
  for (const [label, value] of Object.entries(fields)) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
}

/** 設定の画面で、金額を隠す。画面の切り替わりの途中に押すと効かないので、入るまで押す */
export async function hideAmounts(page: Page): Promise<void> {
  const hide = page.getByRole('switch', { name: '金額を隠す' });
  await expect(async () => {
    if (!(await hide.isChecked())) await hide.click();
    await expect(hide).toBeChecked({ timeout: 1000 });
  }).toPass();
}

/** まだ送っていない変更の印がない */
export async function sent(page: Page): Promise<void> {
  await expect(page.locator('.waiting')).toHaveCount(0);
}

/** 種類を選んで、登録の画面を開く */
export async function startNew(page: Page, kind = '製品'): Promise<void> {
  await pressReady(page, '登録');
  // シートの後ろには、同じ名前の絞り込みのボタンが残っている
  await page
    .getByRole('button', { name: new RegExp(`^${kind}`) })
    .and(page.locator(':not([aria-pressed])'))
    .click();
  await expect(title(page, `${kind}を登録`)).toBeVisible();
}

export const openDetails = (page: Page) => button(page, 'くわしく入れる').click();

/** 一覧から登録し、製品の画面まで進む */
export async function add(page: Page, fields: Record<string, string>): Promise<void> {
  await enter(page, fields);
  await sent(page);
}

/** つながっていなくても、登録できる */
export async function enter(page: Page, fields: Record<string, string>): Promise<void> {
  await startNew(page);
  if (Object.keys(fields).length > 1) await openDetails(page);
  await fill(page, fields);
  await pressReady(page, '保存する');
  await expect(title(page, fields['製品の名前'] ?? '')).toBeVisible();
}

export async function remove(page: Page): Promise<void> {
  await pressReady(page, 'この製品を消す');
  await pressReady(page, '消す');
  await expect(page.getByText('を消しました')).toBeVisible();
}

export async function openDeleted(page: Page): Promise<void> {
  await tab(page, '設定').click();
  await page.getByRole('link', { name: /消したもの/ }).click();
  await expect(title(page, '消したもの')).toBeVisible();
}

/** 同じ人の、2 台目の端末。一覧を開いておく */
export async function secondDevice(
  context: BrowserContext,
  email: string,
  first: string,
  key: string,
) {
  const page = await context.newPage();
  await page.goto('/');
  await enterByEmail(page, email, first);
  await unlockWithRecoveryKey(page, key);
  await tab(page, '一覧').click();
  return page;
}

/** 押すと始まる保存の、名前と中身 */
export async function downloaded(
  page: Page,
  press: () => Promise<void>,
): Promise<{ name: string; bytes: Buffer<ArrayBuffer> }> {
  const download = page.waitForEvent('download');
  await press();
  const saved = await download;
  return { name: saved.suggestedFilename(), bytes: await readFile(await saved.path()) };
}

/**
 * 書き出した ZIP の中の、ファイルの名前と中身
 * @param recoveryKey 設定の「全部書き出す」では、確かめるのに要る
 */
export async function exportedFiles(
  page: Page,
  recoveryKey?: string,
): Promise<Map<string, Buffer>> {
  const { bytes } = await downloaded(page, () =>
    recoveryKey === undefined
      ? button(page, 'ファイルに書き出す').click()
      : exportWithRecoveryKey(page, recoveryKey),
  );
  await expect(page.getByText('件を書き出しました')).toBeVisible();
  return new Map([...unzip(bytes)].map(([name, content]) => [name, Buffer.from(content)]));
}

export async function exportWithRecoveryKey(page: Page, recoveryKey: string): Promise<void> {
  await pressReady(page, '復旧キーで確かめて書き出す');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await button(page, '開く').click();
}

/** 書き出した ZIP の中の、自分だけの保管庫の products.json */
export const exportedJson = async (page: Page, recoveryKey?: string): Promise<string> =>
  (await exportedFiles(page, recoveryKey)).get('自分/products.json')?.toString('utf8') ?? '';

/** 端末の控えに置いてあるもの。バイト列は、文字として読む */
export function heldOnDevice(page: Page): Promise<{
  vaults: number;
  products: number;
  unsent: number;
  text: string;
}> {
  return page.evaluate(async () => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(new Error('IndexedDB'));
        };
      });
    const names = (await indexedDB.databases()).map(({ name }) => name);
    if (!names.includes('torisetsu-library'))
      return { vaults: 0, products: 0, unsent: 0, text: '' };
    const database = await done(indexedDB.open('torisetsu-library'));
    const transaction = database.transaction(['vaults', 'products', 'outbox']);
    const [vaults, products, outbox] = await Promise.all([
      done(transaction.objectStore('vaults').getAll()),
      done(transaction.objectStore('products').getAll()),
      done(transaction.objectStore('outbox').getAll()),
    ]);
    database.close();
    const text = JSON.stringify([vaults, products, outbox], (_name, value: unknown) =>
      value instanceof Uint8Array ? new TextDecoder().decode(value) : value,
    );
    return {
      vaults: vaults.length,
      products: products.length,
      unsent: outbox.length,
      text,
    };
  });
}
