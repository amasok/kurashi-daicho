// お金の画面と、金額を隠すスイッチ。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, press, signUp } from './support/identity.ts';
import {
  add,
  button,
  exportedJson,
  fill,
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

/** どの幅でもはみ出さないことを確かめ、MONEY_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const heading = page.getByRole('heading', { level: 1 }).last();
  const shown = (await heading.innerText()).replace(/\s+/g, ' ');
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    // 幅を変えると、横に並ぶ欄が作り直される。落ち着くまで待つ
    if ((await page.locator('.panes').count()) > 0) {
      await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    }
    await expect(page.getByRole('heading', { level: 1, name: shown }).last()).toBeVisible();
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.list-pane, .detail-pane, .totals, .totals dd, .items a, .rows li, .tabs a, .payment, .switch-row, .option, .field',
        ),
      )
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(({ className }) => className),
    );
    expect(cut, `${name} ${String(width)}`).toEqual([]);
    const directory = process.env.MONEY_SHOTS;
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
}

const monthAgo = (page: Page, months: number) =>
  page.evaluate((count) => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() - count, 1).toLocaleDateString('sv-SE');
  }, months);

const totals = (page: Page) => page.locator('.totals dd');
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const hide = (page: Page) => page.getByRole('switch', { name: '金額を隠す' });

async function contract(page: Page, name: string, amount: string, every: '毎月' | '毎年') {
  await tab(page, '一覧').click();
  await startNew(page, '契約');
  await fill(page, { 名前: name, 金額: amount });
  await page.getByRole('radio', { name: every }).check();
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await sent(page);
}

async function addPayment(page: Page, fields: Record<string, string>, every: string) {
  await page.getByRole('link', { name: '支払いを足す' }).click();
  await fill(page, fields);
  await page.getByLabel('払う間隔').selectOption(every);
  await pressReady(page, '保存する');
  await expect(page.locator('.payment').last()).toContainText(fields['何の支払い'] ?? '');
  await sent(page);
}

/** 文字・属性・欄の値の、どこにも金額がない。`円` の前の数字か、入れた数字そのものを探す */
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

test('お金の合計・払っているもの・値上げを見て、保管庫で絞れる', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-196@example.com');
  const errors = watchErrors(page);
  await expect(tab(page, 'お金')).toHaveCount(0);
  // 場所を直に開いても、壊れない
  await page.goto('/money');
  await expect(page.getByText('まだありません。契約を登録すると、合計が出ます。')).toBeVisible();
  await look(page, '01-money-empty');

  await tab(page, '期限').click();
  await startNew(page);
  await openDetails(page);
  await fill(page, { 製品の名前: '架空の洗濯機', 購入価格: '148000' });
  await pressReady(page, '保存する');
  await expect(title(page, '架空の洗濯機')).toBeVisible();
  // 買った値段だけでは、続く支払いにならない
  await expect(tab(page, 'お金')).toHaveCount(0);

  await contract(page, 'ほしぞら動画配信', '990', '毎月');
  await expect(page.locator('.tabs a')).toHaveText(['期限', '一覧', 'お金', '設定']);
  await pressReady(page, '月額の金額が変わった');
  await fill(page, { 金額: '1190' });
  await pressReady(page, '保存する');
  await expect(page.locator('.payment .figures')).toContainText('毎月 1,190円');
  await contract(page, 'くもの写真の保存', '4800', '毎年');
  await tab(page, '一覧').click();
  await startNew(page, '車');
  await fill(page, { 名前: 'うちの車' });
  await pressReady(page, '保存する');
  await addPayment(
    page,
    { 何の支払い: '任意保険', 金額: '62400', いつから: await monthAgo(page, 13) },
    '毎年',
  );

  await tab(page, 'お金').click();
  await expect(title(page, 'お金')).toBeFocused();
  // 1,190 + 400 + 5,200
  await expect(totals(page)).toHaveText(['6,790円', '81,480円']);
  const paying = section(page, '払っているもの').getByRole('listitem');
  await expect(paying).toHaveCount(3);
  await expect(paying.nth(0)).toContainText('うちの車任意保険　毎年 62,400円（月あたり 5,200円）');
  await expect(paying.nth(1)).toContainText('毎月 1,190円');
  await expect(paying.nth(1)).not.toContainText('月あたり');
  await expect(section(page, '金額が変わった記録')).toContainText('990円 → 1,190円');
  await expect(section(page, '金額が変わった記録')).toContainText('200円の値上げ');
  await expect(page.locator('.meter')).toHaveCount(3);
  await expect(page.getByRole('group', { name: '保管庫' })).toHaveCount(0);
  await look(page, '02-money');

  // 開いている間も、来たほうのメニューのまま
  await row(page, 'うちの車').click();
  await expect(title(page, 'うちの車')).toBeVisible();
  await expect(tab(page, 'お金')).toHaveAttribute('aria-current', 'page');
  await look(page, '03-from-money');

  await tab(page, '設定').click();
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await page.getByLabel('保管庫の名前').fill('みどり家');
  await page.getByLabel('あなたの名前').fill('あおい');
  await press(page, '作る');
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await button(page, '開く').click();
  await expect(page.getByRole('heading', { name: 'みどり家' })).toBeVisible();
  await tab(page, 'お金').click();
  await page
    .getByRole('group', { name: '保管庫' })
    .getByRole('button', { name: 'みどり家' })
    .click();
  await expect(totals(page)).toHaveText(['0円', '0円']);
  await expect(page.getByText('この保管庫には、いま払っているものがありません。')).toBeVisible();
  // 絞って空になっても、メニューからは消えない
  await expect(tab(page, 'お金')).toBeVisible();
  await look(page, '04-money-of-vault');
  await page.getByRole('group', { name: '保管庫' }).getByRole('button', { name: 'すべて' }).click();

  // とても大きな金額でも、はみ出さない
  await row(page, 'うちの車').click();
  await addPayment(
    page,
    { 何の支払い: '桁の多い支払い', 金額: '999999999', いつから: await monthAgo(page, 2) },
    '毎月',
  );
  await tab(page, 'お金').click();
  await expect(totals(page).first()).toHaveText('1,000,006,789円');
  await look(page, '05-large');
  expect(errors).toEqual([]);
});

test('支払いの内訳を入れて、直して、外せる', async ({ page }) => {
  await signUp(page, 'e2e-338@example.com');
  const errors = watchErrors(page);
  await startNew(page, '契約');
  await fill(page, { 名前: '架空のスポーツクラブ' });
  await pressReady(page, '保存する');
  await expect(title(page, '架空のスポーツクラブ')).toBeVisible();

  const item = async (index: number, name: string, amount: string) => {
    await button(page, '内訳を足す').click();
    await expect(page.getByLabel(`内訳 ${String(index)} の名前`)).toBeFocused();
    await page.getByLabel(`内訳 ${String(index)} の名前`).fill(name);
    await page.locator('.payment-item').last().getByLabel('金額').fill(amount);
  };
  await page.getByRole('link', { name: '支払いを足す' }).click();
  await fill(page, { 何の支払い: '月額', いつから: await monthAgo(page, 3) });
  await item(1, '水泳教室', '6000');
  await item(2, '追加プラン', '2,000');
  const total = page.getByRole('button', { name: /内訳の合計 8,000円/ });
  await look(page, '30-add-payment');
  await total.click();
  await expect(page.getByLabel('金額', { exact: true })).toHaveValue('8000');
  await expect(page.getByText('内訳の合計を、金額に入れました。')).toBeFocused();
  await expect(total).toHaveCount(0);
  // 間違いのある行へ戻す
  await item(3, '', '500');
  await pressReady(page, '保存する');
  await expect(page.getByLabel('内訳 3 の名前')).toBeFocused();
  await expect(page.getByText('内訳の名前を、40 文字までで')).toBeVisible();
  await button(page, '内訳 3 を外す').click();
  await expect(button(page, '内訳を足す')).toBeFocused();
  await pressReady(page, '保存する');

  const breakdown = page.getByRole('list', { name: '内訳' }).getByRole('listitem');
  await expect(breakdown).toHaveText(['水泳教室6,000円', '追加プラン2,000円']);
  await sent(page);
  await pressReady(page, '月額の金額が変わった');
  await expect(page.getByRole('button', { name: /内訳の合計/ })).toHaveCount(0);
  await fill(page, { 金額: '8800' });
  await pressReady(page, '保存する');
  await expect(breakdown).toHaveText(['水泳教室6,000円', '追加プラン2,000円', 'そのほか800円']);
  await look(page, '31-detail');
  await button(page, '月額の金額が変わった').click();
  await expect(page.getByRole('button', { name: /内訳の合計 8,000円/ })).toBeVisible();
  await button(page, 'やめる').click();

  await page.getByRole('link', { name: '月額の支払いを直す' }).click();
  await expect(page.getByLabel('内訳 2 の名前')).toHaveValue('追加プラン');
  await look(page, '32-edit-payment');
  await page.locator('.payment-item').last().getByLabel('金額').fill('3000');
  await pressReady(page, '保存する');
  await expect(breakdown).toHaveText(['水泳教室6,000円', '追加プラン3,000円', '割引など−200円']);
  // 合計は、金額の記録だけから求める
  await tab(page, 'お金').click();
  await expect(totals(page).first()).toHaveText('8,800円');
  await tab(page, '一覧').click();
  await page.getByRole('searchbox').fill('水泳');
  await expect(page.getByRole('heading', { name: '1 件見つかりました' })).toBeVisible();
  await row(page, '架空のスポーツクラブ').click();
  await page.getByRole('link', { name: '月額の支払いを直す' }).click();
  await page.locator('.payment-item').last().getByLabel('金額').fill('');
  await button(page, '内訳 1 を外す').click();
  await pressReady(page, '保存する');
  await expect(breakdown).toHaveText(['追加プラン']);
  expect(errors).toEqual([]);
});

test('入れ間違えた金額を、「お金」と「支払いを直す」から直せる', async ({ page }) => {
  await signUp(page, 'e2e-339@example.com');
  const errors = watchErrors(page);
  await contract(page, 'ほしぞら動画配信', '990', '毎月');
  await pressReady(page, '月額の金額が変わった');
  await expect(page.getByText('入れ間違いなら、上の記録を押すと直せます。')).toBeVisible();
  await fill(page, { 金額: '11900' });
  await pressReady(page, '保存する');
  await expect(page.locator('.payment .figures')).toContainText('毎月 11,900円');
  await expect(page.locator('.payment .rows a').first()).toContainText('直す');
  await look(page, '33-detail-history');

  await tab(page, 'お金').click();
  const changes = section(page, '金額が変わった記録');
  await look(page, '34-money');
  await changes.getByRole('link', { name: /ほしぞら動画配信/ }).click();
  await expect(title(page, '金額の記録を直す')).toBeVisible();
  await expect(page.getByLabel('金額', { exact: true })).toHaveValue('11900');
  await look(page, '35-edit-history');
  await fill(page, { 金額: '1190' });
  await pressReady(page, '保存する');
  // 直しても、戻っても、「お金」に戻る
  await expect(title(page, 'お金')).toBeVisible();
  await expect(changes).toContainText('990円 → 1,190円');
  await changes.getByRole('link').click();
  await button(page, '戻る').click();
  await expect(title(page, 'お金')).toBeVisible();

  await row(page, 'ほしぞら動画配信').first().click();
  await page.getByRole('link', { name: '月額の支払いを直す' }).click();
  await expect(section(page, '金額')).toContainText('毎月 1,190円');
  await look(page, '36-edit-payment-price');
  await page.getByRole('link', { name: '金額を直す' }).click();
  await page.getByLabel('払う間隔').selectOption('毎年');
  await pressReady(page, '保存する');
  await expect(title(page, '支払いを直す')).toBeVisible();
  await expect(section(page, '金額')).toContainText('毎年 1,190円');
  expect(errors).toEqual([]);
});

test('隠すと、どの画面にも金額が出ず、開き直しても一瞬も見えない', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-197@example.com');
  const errors = watchErrors(page);
  const sentBodies: string[] = [];
  page.on('request', (request) => {
    // 設定の画面が聞くものは、切り替えと重なることがある
    if (request.method() !== 'GET') sentBodies.push(`${request.url()} ${request.postData() ?? ''}`);
  });
  const amounts = ['734519', '862947', '945183', '391746'];
  await add(page, { 製品の名前: '架空の除湿機' });
  const disposed = new URL(page.url()).pathname;
  await pressReady(page, '手放した');
  await page.getByRole('radio', { name: '売った' }).check();
  await fill(page, { いくらで: '391746' });
  await pressReady(page, '手放したものに移す');
  await expect(page.getByText('（売った、391,746円）')).toBeVisible();
  await sent(page);
  await tab(page, '一覧').click();
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: 'うちの車', 次の車検: '2096-03-14', 購入価格: '945183' });
  await pressReady(page, '保存する');
  await expect(title(page, 'うちの車')).toBeVisible();
  const detail = new URL(page.url()).pathname;
  await addPayment(
    page,
    { 何の支払い: '任意保険', 金額: '734519', いつから: await monthAgo(page, 13) },
    '毎年',
  );
  await page.getByRole('link', { name: '任意保険の支払いを直す' }).click();
  await page.getByLabel('一緒に払う更新').selectOption('車検');
  await pressReady(page, '保存する');
  await pressReady(page, '任意保険の金額が変わった');
  await fill(page, { 金額: '862947' });
  await pressReady(page, '保存する');
  await expect(page.locator('.payment .figures')).toContainText('862,947円');
  await sent(page);
  const history = await page
    .locator('.payment .rows a')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
  expect(history).toHaveLength(2);

  await tab(page, '設定').click();
  await expect(hide(page)).not.toBeChecked();
  await look(page, '10-settings');
  sentBodies.length = 0;
  await hide(page).click();
  await expect(hide(page)).toBeChecked();
  expect(sentBodies).toEqual([]);
  await look(page, '11-settings-on');

  await tab(page, 'お金').click();
  await expect(totals(page)).toHaveText(['•••円', '•••円']);
  await expect(section(page, '払っているもの')).toContainText('毎年 •••円（月あたり •••円）');
  await expect(section(page, '金額が変わった記録')).toContainText('•••円 → •••円');
  await expect(page.locator('.meter')).toHaveCount(0);
  await hidesAll(page, ...amounts);
  await look(page, '12-money-hidden');
  await page.setViewportSize({ width: 1200, height: 844 });
  await row(page, 'うちの車').first().click();
  await expect(page.locator('.payment')).toContainText('約 •••円');
  await hidesAll(page, ...amounts);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.list-pane')).toHaveCount(0);
  await look(page, '13-detail-hidden');

  await pressReady(page, '車検を更新した');
  await expect(page.getByText('いまの金額（毎年 •••円）で記録します')).toBeVisible();
  await page.getByText('かかったお金とメモを残す').click();
  await expect(page.getByLabel('任意保険の金額（毎年）')).toHaveValue('•••円');
  await hidesAll(page, ...amounts);
  await look(page, '14-renew-hidden');
  // 触れなくても、いまの金額のまま保存できる
  await pressReady(page, '更新する');
  await expect(section(page, '更新の記録')).toContainText('•••円');
  await sent(page);

  // 数字が出たことがあれば、残しておく
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { seenAmounts: seen });
    new MutationObserver(() => {
      seen.push(...(document.documentElement.textContent.match(/\d\s*円/g) ?? []));
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const seenAmounts = () =>
    page.evaluate(() => (window as unknown as { seenAmounts: string[] }).seenAmounts);
  const neverSeen = async () => {
    expect(await seenAmounts()).toEqual([]);
  };
  for (const [path, shown] of [
    ['/money', page.getByText('毎年 •••円')],
    ['/', page.getByRole('searchbox')],
    ['/list', row(page, 'うちの車')],
    [detail, page.locator('.payment')],
    [disposed, page.getByText('（売った、•••円）')],
    [`${detail}/edit`, page.getByLabel('購入価格')],
    [history[0] ?? '', page.getByLabel(/^金額/)],
    [history[1] ?? '', page.getByLabel(/^金額/)],
    ['/settings', hide(page)],
    ['/settings/deleted', title(page, '消したもの')],
    ['/settings/export', page.getByText('書き出したファイルには入ります')],
  ] as const) {
    await page.goto(path);
    await expect(shown.first()).toBeVisible();
    await hidesAll(page, ...amounts);
    await neverSeen();
  }
  await look(page, '15-export-hidden');
  // 書き出したものには入る
  const saved = await exportedJson(page, recoveryKey);
  for (const amount of amounts) expect(saved).toContain(amount);

  // 金額で探しても当たらない
  await page.goto('/');
  await page.getByRole('searchbox').fill('862947');
  await expect(page.getByRole('heading', { name: '見つかりません' })).toBeVisible();
  await page.getByRole('searchbox').fill('うちの車');
  await expect(page.getByRole('heading', { name: '1 件見つかりました' })).toBeVisible();
  await neverSeen();

  // 欄に触れたら、直せる。直さなければ、隠した印で上書きしない
  await page.goto(`${detail}/edit`);
  const price = page.getByLabel('購入価格', { exact: true });
  await expect(price).toHaveValue('•••円');
  await expect(price).toHaveAccessibleDescription(/欄に触れると見えます/);
  await look(page, '16-edit-hidden');
  await fill(page, { メモ: '鍵は玄関' });
  await pressReady(page, '保存する');
  await expect(page.getByText('鍵は玄関')).toBeVisible();
  await pressReady(page, '編集');
  await price.focus();
  await expect(price).toHaveValue('945183');
  // 打つと、前の金額と置き換わる
  await page.keyboard.type('950000');
  await page.getByLabel('メモ').focus();
  await expect(price).toHaveValue('950000');
  await look(page, '17-edit-touched');
  await pressReady(page, '保存する');
  await expect(page.locator('.facts')).toContainText('•••円');
  await sent(page);

  await tab(page, '設定').click();
  await hide(page).click();
  await expect(hide(page)).not.toBeChecked();
  await page.goto(detail);
  await expect(page.locator('.facts')).toContainText('950,000円');
  // 上の確かめが、数字に気づけることも確かめる
  expect(await seenAmounts()).not.toEqual([]);
  await expect(section(page, '更新の記録')).toContainText('862,947円');
  expect(errors).toEqual([]);
});

test('重なりを選ぶ画面でも隠し、押したときだけ見せる。ほかの端末には効かない', async ({
  browser,
  page,
}) => {
  const email = 'e2e-198@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await startNew(page);
  await openDetails(page);
  await fill(page, { 製品の名前: '架空の炊飯器', 購入価格: '30000' });
  await pressReady(page, '保存する');
  await expect(title(page, '架空の炊飯器')).toBeVisible();
  await sent(page);
  await tab(page, '設定').click();
  await hide(page).click();
  await tab(page, '一覧').click();
  await row(page, '架空の炊飯器').click();
  await expect(page.locator('.facts')).toContainText('•••円');

  const phone = await browser.newContext();
  const other = await secondDevice(phone, email, code, recoveryKey);
  await row(other, '架空の炊飯器').click();
  await expect(other.locator('.facts')).toContainText('30,000円');

  const edit = async (target: Page, amount: string) => {
    await pressReady(target, '編集');
    await fill(target, { 購入価格: amount });
    await pressReady(target, '保存する');
    await expect(button(target, '編集')).toBeVisible();
  };
  // 送る要求だけを止めておく
  await page.route('**/api/library/vaults/*/products/*', (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue(),
  );
  await edit(page, '734519');
  await edit(other, '862947');
  await sent(other);
  await page.unroute('**/api/library/vaults/*/products/*');
  await page.reload();
  await page.getByRole('link', { name: '残すほうを選ぶ' }).click();
  await expect(page.getByRole('heading', { name: /購入価格.*どちらが正しい/ })).toBeVisible();
  await expect(page.locator('.option strong')).toHaveText(['•••円', '•••円']);
  await hidesAll(page, '734519', '862947');
  await look(page, '20-overlap-hidden');
  // 見る前は、押しても選んだことにならない
  await expect(button(page, 'これを残す')).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('radio').first().press('Enter');
  await expect(page.locator('.option strong')).toHaveText(['•••円', '•••円']);
  await button(page, '選ぶ間だけ金額を見る').click();
  await expect(page.locator('.option strong')).toHaveText(['734,519円', '862,947円']);
  await expect(button(page, '選ぶ間だけ金額を見る')).toHaveCount(0);
  await expect(page.getByRole('radio', { name: '734,519円' })).toBeFocused();
  await look(page, '21-overlap-shown');
  await page.getByRole('radio', { name: '862,947円' }).check();
  await pressReady(page, 'これを残す');
  await expect(page.locator('.facts')).toContainText('•••円');
  await hidesAll(page, '734519', '862947');
  await phone.close();
});
