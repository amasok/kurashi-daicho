// お金の画面と、金額を隠すスイッチを壊しにいく。中身は架空のもの
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { connectAgent, note } from './support/agents.ts';
import { signOut, signUp, enterByEmail, unlockWithRecoveryKey } from './support/identity.ts';
import {
  button,
  exportedJson,
  fill,
  openDeleted,
  openDetails,
  pressReady,
  row,
  secondDevice,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

const hide = (page: Page) => page.getByRole('switch', { name: '金額を隠す' });
const totals = (page: Page) => page.locator('.totals dd');

async function toggle(page: Page, on: boolean) {
  await tab(page, '設定').click();
  await hide(page).click();
  await expect(hide(page)).toBeChecked({ checked: on });
}

/** 文字・属性・欄の値の、どこにも金額がない */
async function hidesAll(page: Page, ...amounts: string[]): Promise<void> {
  const found = await page.evaluate((entered) => {
    const values = Array.from(document.querySelectorAll('input, textarea'), (field) =>
      field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : '',
    );
    const text = [document.body.textContent, ...values].join('\n');
    const all = `${document.documentElement.outerHTML}\n${text}`.replaceAll(',', '');
    return [...(text.match(/[\d,]+\s*円/g) ?? []), ...entered.filter((one) => all.includes(one))];
  }, amounts);
  expect(found, page.url()).toEqual([]);
}

/** この後に開く画面で、金額が 1 度でも出たら残す */
async function watchFlashes(page: Page): Promise<() => Promise<void>> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { seenAmounts: seen });
    new MutationObserver(() => {
      seen.push(...(document.documentElement.textContent.match(/\d\s*円/g) ?? []));
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  return async () => {
    expect(
      await page.evaluate(() => (window as unknown as { seenAmounts: string[] }).seenAmounts),
    ).toEqual([]);
  };
}

async function contract(page: Page, name: string, amount: string): Promise<string> {
  await tab(page, '一覧').click();
  await startNew(page, '契約');
  await fill(page, { 名前: name, 金額: amount });
  await page.getByRole('radio', { name: '毎月' }).check();
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await sent(page);
  return new URL(page.url()).pathname;
}

async function product(page: Page, name: string, price: string): Promise<string> {
  await tab(page, '一覧').click();
  await startNew(page);
  await openDetails(page);
  await fill(page, { 製品の名前: name, 購入価格: price });
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await sent(page);
  return new URL(page.url()).pathname;
}

test('隠した金額の欄は、押して打てば置き換わり、空・間違い・保存しないのどれでも壊れない', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-178@example.com');
  const detail = await product(page, '架空の冷蔵庫', '734519');
  await toggle(page, true);

  const price = page.getByLabel('購入価格', { exact: true });
  const edit = async () => {
    await page.goto(`${detail}/edit`);
    await expect(price).toHaveValue('•••円');
  };

  // 指やマウスで押してから打つ。印や前の金額に打ち足されない
  await edit();
  await price.click();
  await expect(price).toHaveValue('734,519');
  await page.keyboard.type('862947');
  await expect(price).toHaveValue('862,947');

  // 触れずに、ほかの欄だけ直して Enter で保存する
  await edit();
  await page.getByLabel('メモ').fill('架空のメモ');
  await page.getByLabel('製品の名前', { exact: true }).press('Enter');
  await expect(page.getByText('架空のメモ')).toBeVisible();
  await sent(page);
  await hidesAll(page, '734519', '862947');

  // 間違った金額を入れたときの文にも、前の金額は出ない
  await edit();
  await price.click();
  await price.fill('架空');
  await pressReady(page, '保存する');
  await expect(price).toHaveAttribute('aria-invalid', 'true');
  await expect(price).toHaveValue('架空');
  await expect(page.locator('[role="alert"]').filter({ hasText: /./ })).not.toContainText('734');
  await price.fill('945183');
  await pressReady(page, '保存する');
  await expect(page.locator('.facts')).toContainText('•••円');
  await sent(page);
  expect(await exportedAfterVisit(page, recoveryKey)).toContain('945183');

  // 触れて空にしたら、金額は消える。印は残らない
  await edit();
  await price.click();
  await price.fill('');
  await page.getByLabel('メモ').focus();
  await expect(price).toHaveValue('');
  await pressReady(page, '保存する');
  await expect(button(page, '編集')).toBeVisible();
  await expect(page.locator('.facts')).toHaveCount(0);
  await sent(page);
  const emptied = await exportedAfterVisit(page, recoveryKey);
  expect(emptied).not.toContain('945183');
  expect(emptied).not.toContain('•••');

  // 「金額が変わった」の空の欄は隠さない。保存した後は隠れる
  const paid = await contract(page, '架空の見守り', '135791');
  await pressReady(page, '月額の金額が変わった');
  const changed = page.getByLabel('金額', { exact: true });
  await expect(changed).toHaveValue('');
  await changed.fill('246813');
  await expect(changed).toHaveValue('246,813');
  await pressReady(page, '保存する');
  // 打っていた欄が閉じてから確かめる
  await expect(changed).toHaveCount(0);
  await expect(page.locator('.payment .rows li')).toHaveCount(2);
  await hidesAll(page, '135791', '246813');
  await sent(page);

  // 記録を直す画面を、触れずに保存する
  await page.locator('.payment .rows a').first().click();
  await expect(page.getByLabel(/^金額/)).toHaveValue('•••円');
  await hidesAll(page, '135791', '246813');
  await pressReady(page, '保存する');
  await expect(page).toHaveURL(new RegExp(`${paid}$`));
  await expect(page.locator('.payment .figures')).toContainText('毎月 •••円');
  await sent(page);
  const saved = await exportedAfterVisit(page, recoveryKey);
  expect(saved).toContain('135791');
  expect(saved).toContain('246813');
  expect(saved).not.toContain('•••');

  // ログアウトして開き直しても、この端末では隠したまま
  const flashes = await watchFlashes(page);
  await page.goto('/money');
  await expect(totals(page)).toHaveText(['•••円', '•••円']);
  await flashes();
});

async function exportedAfterVisit(page: Page, recoveryKey: string): Promise<string> {
  await page.goto('/settings/export');
  return exportedJson(page, recoveryKey);
}

test('別のタブ・手放したもの・消したもの・オフライン・送っていない変更・開き直しでも、金額が出ない', async ({
  context,
  page,
}) => {
  const email = 'e2e-179@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const sold = await product(page, '架空の扇風機', '734519');
  const kept = await product(page, '架空の加湿器', '945183');
  await contract(page, '架空の定期便', '862947');
  const amounts = ['734519', '862947', '945183'];

  // 別のタブで切り替える。開いたままのお金と、編集の画面にも効く
  await tab(page, 'お金').click();
  await expect(totals(page).first()).toHaveText('862,947円');
  const form = await context.newPage();
  await form.setViewportSize({ width: 390, height: 844 });
  await form.goto(`${kept}/edit`);
  await expect(form.getByLabel('購入価格', { exact: true })).toHaveValue('945,183');
  const settings = await context.newPage();
  await settings.setViewportSize({ width: 390, height: 844 });
  await settings.goto('/settings');
  await hide(settings).click();
  await expect(totals(page)).toHaveText(['•••円', '•••円']);
  await hidesAll(page, ...amounts);
  await expect(form.getByLabel('購入価格', { exact: true })).toHaveValue('•••円');
  await hidesAll(form, ...amounts);
  await hide(settings).click();
  await expect(totals(page).first()).toHaveText('862,947円');
  await expect(form.getByLabel('購入価格', { exact: true })).toHaveValue('945,183');
  await hide(settings).click();
  await expect(hide(settings)).toBeChecked();
  await form.close();
  await settings.close();

  // 手放したもの
  await page.goto(sold);
  await pressReady(page, '手放した');
  await fill(page, { いくらで: '321987' });
  amounts.push('321987');
  await pressReady(page, '手放したものに移す');
  await expect(page.getByText('手放したものに移しました。')).toBeVisible();
  await sent(page);
  await hidesAll(page, ...amounts);
  await tab(page, '一覧').click();
  await expect(page.getByText(/に手放した/)).toBeVisible();
  await hidesAll(page, ...amounts);
  await page.getByRole('searchbox').fill('架空');
  await expect(row(page, '架空の扇風機')).toBeVisible();
  await hidesAll(page, ...amounts);

  // 消したもの
  await page.goto(kept);
  await pressReady(page, 'この製品を消す');
  await pressReady(page, '消す');
  await expect(page.getByText('を消しました')).toBeVisible();
  await hidesAll(page, ...amounts);
  await openDeleted(page);
  await expect(page.getByText('架空の加湿器')).toBeVisible();
  await hidesAll(page, ...amounts);

  // オフラインで開き、直して、まだ送っていない変更を見る
  await sent(page);
  await page.goto('/');
  await expect(page.getByRole('searchbox')).toBeVisible();
  const flashes = await watchFlashes(page);
  await context.setOffline(true);
  await page.goto('/money');
  await expect(totals(page)).toHaveText(['•••円', '•••円']);
  await hidesAll(page, ...amounts);
  await flashes();
  await row(page, '架空の定期便').click();
  await pressReady(page, '月額の金額が変わった');
  await fill(page, { 金額: '975319' });
  await pressReady(page, '保存する');
  await expect(page.locator('.payment .figures')).toContainText('毎月 •••円');
  await tab(page, '設定').click();
  await page.getByRole('link', { name: /まだ送っていない変更/ }).click();
  await expect(title(page, 'まだ送っていない変更')).toBeVisible();
  await expect(page.locator('.items li')).toHaveCount(1);
  await hidesAll(page, ...amounts, '975319');
  await page.reload();
  await expect(page.locator('.items li')).toHaveCount(1);
  await hidesAll(page, ...amounts, '975319');
  await flashes();
  await context.setOffline(false);
  await expect.poll(() => page.locator('.items li').count()).toBe(0);

  // ログアウトして入り直す
  await page.goto('/');
  await signOut(page);
  await enterByEmail(page, email, code);
  await unlockWithRecoveryKey(page, recoveryKey);
  await tab(page, 'お金').click();
  await expect(totals(page)).toHaveText(['•••円', '•••円']);
  await hidesAll(page, ...amounts, '975319');
  await flashes();
});

async function addByAgent(
  page: Page,
  request: APIRequestContext,
  recoveryKey: string,
): Promise<void> {
  const { call } = await connectAgent(page, request, recoveryKey);
  const added = await call('add_product', {
    kind: 'contract',
    name: '架空の回線',
    payments: [{ name: '月額', amount: 534_217, every: 1 }],
  });
  expect(added).toContain('"added":true');
}

test('エージェントが入れた記録と、金額のある更新の記録の重なりでも隠し、お金の画面の出入りでメニューが壊れない', async ({
  browser,
  page,
  request,
}) => {
  const email = 'e2e-180@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await toggle(page, true);
  await addByAgent(page, request, recoveryKey);
  await tab(page, '一覧').click();
  await row(page, '架空の回線').click();
  await expect(note(page)).toBeVisible();
  await expect(page.locator('.payment .figures')).toContainText('毎月 •••円');
  await hidesAll(page, '534217');
  await pressReady(page, '合っています');
  await expect(note(page)).toHaveCount(0);
  await sent(page);
  const detail = new URL(page.url()).pathname;

  // 2 台で、同じ金額の記録を違う額に直す
  const phone = await browser.newContext();
  const other = await secondDevice(phone, email, code, recoveryKey);
  await row(other, '架空の回線').click();
  await expect(other.locator('.payment .figures')).toContainText('534,217円');
  const edit = async (target: Page, amount: string) => {
    await target.locator('.payment .rows a').first().click();
    const field = target.getByLabel(/^金額/);
    await field.click();
    await field.fill(amount);
    await pressReady(target, '保存する');
    await expect(target.locator('.payment')).toBeVisible();
  };
  await page.route('**/api/library/vaults/*/products/*', (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue(),
  );
  await edit(page, '734519');
  await edit(other, '862947');
  await sent(other);
  await page.unroute('**/api/library/vaults/*/products/*');
  await page.reload();
  await page.getByRole('link', { name: '残すほうを選ぶ' }).click();
  await expect(page.locator('.option strong')).toHaveCount(2);
  for (const text of await page.locator('.option strong').allInnerTexts()) {
    expect(text).toContain('•••円');
  }
  await hidesAll(page, '734519', '862947', '534217');
  await button(page, '選ぶ間だけ金額を見る').click();
  await expect(page.locator('.option strong').first()).toContainText('734,519円');

  // 画面を離れて戻ると、また隠れる
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${detail}$`));
  await hidesAll(page, '734519', '862947', '534217');
  await page.getByRole('link', { name: '残すほうを選ぶ' }).click();
  await expect(button(page, '選ぶ間だけ金額を見る')).toBeVisible();
  await hidesAll(page, '734519', '862947', '534217');
  await button(page, '選ぶ間だけ金額を見る').click();
  await page.locator('.option input').last().check();
  await pressReady(page, 'これを残す');
  await expect(page.locator('.payment .figures')).toContainText('毎月 •••円');
  await sent(page);
  await phone.close();

  // お金から開いて消すと、お金に戻り、メニューの「お金」はなくなる。どこにも行けなくはならない
  await tab(page, 'お金').click();
  await row(page, '架空の回線').click();
  await expect(tab(page, 'お金')).toHaveAttribute('aria-current', 'page');
  await page.setViewportSize({ width: 1200, height: 844 });
  await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(2);
  await expect(page.getByRole('region', { name: 'お金の一覧' })).toBeVisible();
  await expect(tab(page, 'お金')).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(page).toHaveURL(/\/money$/);
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`${detail}$`));
  await expect(tab(page, 'お金')).toHaveAttribute('aria-current', 'page');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.list-pane')).toHaveCount(0);
  await expect(tab(page, 'お金')).toHaveAttribute('aria-current', 'page');
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await expect(page.getByText('を消しました')).toBeVisible();
  await expect(page).toHaveURL(/\/money$/);
  await expect(totals(page)).toHaveText(['•••円', '•••円']);
  await expect(tab(page, 'お金')).toHaveCount(0);
  // 戻ると消した記録の場所。メニューから抜けられる
  await page.goBack();
  await tab(page, '一覧').click();
  await expect(tab(page, '一覧')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.tabs a')).toHaveText(['期限', '一覧', '設定']);
});
