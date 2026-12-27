// 手放した記録と、保管庫ごとの書き出し。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import {
  addAuthenticator,
  enterByEmail,
  fits,
  heading,
  HOME,
  noteRecoveryKey,
  press,
  signUp,
} from './support/identity.ts';

import {
  add,
  button,
  downloaded,
  exportedFiles,
  exportWithRecoveryKey,
  fill,
  pressReady,
  row,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

/** 画面のエラーを集める。ログインする前の 401 は数えないように、ログインの後に呼ぶ */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/** どの幅でもはみ出さない。EXPORT_SHOTS に置き場所を渡したときだけ、写真も撮る */
async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.EXPORT_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    if ((await page.locator('.panes').count()) > 0) {
      await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    }
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll('.detail-pane, .field, .chips, .chips label, .note, .button'),
      )
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(({ className }) => className),
    );
    expect(cut, `${name} ${String(width)}`).toEqual([]);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
}

const EXPORT = '/settings/export';
const vaultChoice = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });

test('手放した日・方法・金額・相手を残し、取り消すとすべて消える', async ({ page }) => {
  await signUp(page, 'e2e-201@example.com');
  const errors = watchErrors(page);
  await add(page, { 製品の名前: '架空の加湿器', 購入価格: '12800' });
  const detail = new URL(page.url()).pathname;
  await pressReady(page, '手放した');
  await expect(page.getByText('ふだんの一覧と期限から外します')).toBeFocused();
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
  await look(page, '01-dispose');
  await button(page, 'やめる').click();
  await expect(button(page, '手放した')).toBeFocused();

  await pressReady(page, '手放した');
  await page.getByRole('radio', { name: '売った' }).check();
  await fill(page, { 手放した日: '2026-11-03', いくらで: '5千円', '相手・店': '架空の中古店' });
  await pressReady(page, '手放したものに移す');
  await expect(page.getByLabel('いくらで')).toBeFocused();
  await expect(page.getByLabel('いくらで')).toHaveAccessibleDescription(/数字だけで/);
  await look(page, '02-dispose-mistake');
  await fill(page, { いくらで: '５，０００' });
  await pressReady(page, '手放したものに移す');
  await expect(page.getByText('手放したものに移しました')).toBeFocused();
  const note = page.getByText('2026年11月3日に手放しました（売った、5,000円、架空の中古店）');
  await expect(note).toBeVisible();
  await sent(page);
  await look(page, '03-disposed');
  await tab(page, '一覧').click();
  await expect(row(page, '架空の加湿器')).toContainText('2026年11月3日に売った');
  await look(page, '04-list');

  await page.goto(detail);
  await expect(note).toBeVisible();
  await pressReady(page, '一覧に戻す');
  await expect(note).toHaveCount(0);
  // 入れ直すときに、前の金額や相手は残っていない
  await pressReady(page, '手放した');
  await expect(page.getByLabel('いくらで')).toHaveValue('');
  await pressReady(page, '手放したものに移す');
  await expect(page.getByText(/に手放しました$/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('パスキーで確かめてから書き出す。やめたら始まらない', async ({ page }) => {
  await addAuthenticator(page);
  await page.goto('/');
  await enterByEmail(page, 'e2e-202@example.com');
  const recoveryKey = await noteRecoveryKey(page);
  await press(page, '登録する');
  await press(page, 'パスキーを作る');
  await expect(heading(page, HOME)).toBeVisible();
  const errors = watchErrors(page);
  await add(page, { 製品の名前: '架空の炊飯器' });
  await page.goto(EXPORT);
  await expect(title(page, '全部書き出す')).toBeVisible();
  // 保管庫が 1 つなら、選ばせない
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(button(page, 'パスキーで確かめて書き出す')).toBeVisible();
  await look(page, '10-export-passkey');

  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  await pressReady(page, '復旧キーで確かめて書き出す');
  await page.getByRole('button', { name: '戻る' }).click();
  await expect(button(page, '復旧キーで確かめて書き出す')).toBeFocused();
  // 1 文字ずつ違うものは、形の検査か、鍵の検査で断る
  await exportWithRecoveryKey(
    page,
    recoveryKey.replace(/^./, (one) => (one === 'A' ? 'B' : 'A')),
  );
  await expect(page.locator('.problem')).toBeVisible();
  await expect(page.getByLabel('復旧キー', { exact: true })).toBeVisible();
  await look(page, '11-recovery-key-problem');
  await page.getByRole('button', { name: '戻る' }).click();
  await expect(page.locator('.problem')).toHaveCount(0);
  expect(downloads).toEqual([]);

  const { name } = await downloaded(page, () => pressReady(page, 'パスキーで確かめて書き出す'));
  expect(name).toMatch(/\.zip$/);
  await expect(page.getByText('1 件を書き出しました')).toBeVisible();
  await look(page, '12-exported');

  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(title(page, '全部書き出す')).toBeVisible();
  expect(errors).toEqual([]);
  await page.context().setOffline(true);
  await expect(page.getByText('つながっているときに始められます')).toBeVisible();
  await expect(button(page, '復旧キーで確かめて書き出す')).toHaveAttribute('aria-disabled', 'true');
});

test('選んだ保管庫だけを書き出す。悪い名前の保管庫でも、フォルダの外に出ない', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-203@example.com');
  const errors = watchErrors(page);
  await add(page, { 製品の名前: '架空の炊飯器' });
  await tab(page, '設定').click();
  await page.getByRole('link', { name: '作る', exact: true }).click();
  const vault = '../../山/の家';
  await fill(page, { 保管庫の名前: vault, あなたの名前: 'あおい' });
  await button(page, '作る').click();
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await button(page, '開く').click();
  await expect(page.getByRole('heading', { name: '山/の家' })).toBeVisible();
  await tab(page, '一覧').click();
  await startNew(page);
  await page.getByRole('radio', { name: '共有の保管庫' }).check();
  await fill(page, { 製品の名前: '架空のテント' });
  await pressReady(page, '保存する');
  await expect(title(page, '架空のテント')).toBeVisible();
  await sent(page);

  await page.goto(EXPORT);
  await expect(vaultChoice(page, vault)).toBeChecked();
  await expect(vaultChoice(page, '自分だけ')).toBeChecked();
  await look(page, '20-vaults');
  const all = await exportedFiles(page, recoveryKey);
  const folders = new Set([...all.keys()].map((path) => path.split('/')[0]));
  expect(folders.size).toBe(3);
  for (const path of all.keys()) expect(path).not.toMatch(/\.\.|\\|^\//);
  expect(JSON.parse(all.get('export.json')?.toString('utf8') ?? '')).toMatchObject({
    format: 1,
    vaults: [
      { folder: '自分だけ', name: '自分だけ', kind: 'personal' },
      { name: vault, kind: 'shared' },
    ],
  });
  const everything = [...all.values()].map((bytes) => bytes.toString('utf8')).join('\n');
  expect(everything).toContain('架空の炊飯器');
  expect(everything).toContain('架空のテント');
  // 人の名前は入れない
  expect(everything).not.toContain('あおい');

  await vaultChoice(page, '自分だけ').uncheck();
  await exportWithRecoveryKey(page, recoveryKey.toLowerCase());
  await expect(page.getByText('1 件を書き出しました')).toBeVisible();
  await expect(vaultChoice(page, '自分だけ')).not.toBeChecked();
  await vaultChoice(page, vault).uncheck();
  await expect(button(page, '復旧キーで確かめて書き出す')).toHaveAttribute('aria-disabled', 'true');
  await look(page, '21-none');
  expect(errors).toEqual([]);
});

test('戻った後に前の確かめが届いても、開き直した入力は消えない', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-206@example.com');
  await add(page, { 製品の名前: '架空の扇風機' });
  await page.goto(EXPORT);
  const { promise: gate, resolve: release } = Promise.withResolvers<undefined>();
  let held = 0;
  await page.route('**/recovery-key', async (route) => {
    held += 1;
    if (held === 1) await gate;
    await route.continue();
  });
  await exportWithRecoveryKey(page, recoveryKey);
  await expect.poll(() => held).toBe(1);
  await button(page, '戻る').click();
  await pressReady(page, '復旧キーで確かめて書き出す');
  const form = page.getByLabel('復旧キー', { exact: true });
  await expect(form).toBeVisible();
  release(undefined);
  await expect(button(page, '開く')).toHaveAttribute('aria-disabled', 'false');
  await form.fill(recoveryKey);
  await downloaded(page, () => button(page, '開く').click());
  await expect(page.getByText('1 件を書き出しました')).toBeVisible();
});
