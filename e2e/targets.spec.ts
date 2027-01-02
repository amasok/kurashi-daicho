// 契約と消耗品を、車・製品・家にひも付ける (docs/contract-targets.md)。名前と記録は架空のもの
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, row, sent, startNew, tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';
import { create, person } from './support/shared.ts';

const WIDTHS = [
  [360, 'light'],
  [360, 'dark'],
  [1200, 'light'],
] as const;

/** どの幅でもはみ出さない。TARGETS_SHOTS に置き場所を渡したときだけ、写真も撮る */
async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.TARGETS_SHOTS;
  for (const [width, colorScheme] of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.detail-pane, .list-pane, .rows li, fieldset, .button'))
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(({ className }) => className),
    );
    expect(cut, `${name} ${String(width)}`).toEqual([]);
    if (directory) {
      const path = `${directory}/${name}-${String(width)}-${colorScheme}.png`;
      await page.screenshot({ path, fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize({ width: 390, height: 844 });
}

const blank = (kind: string, name: string, more: object = {}): Product => ({
  ...{ format: 1, kind, name, warranties: [], documents: [], editedAt: 1 },
  ...more,
});
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const dayAfter = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() + count * 864e5).toLocaleDateString('sv-SE'), days);
const choice = (page: Page, name: string) =>
  page.getByRole('list', { name: '対象に選べるもの' }).getByRole('checkbox', {
    name: new RegExp(`^${name}`),
  });
async function open(page: Page, name: string, shown = name): Promise<void> {
  await tab(page, '一覧').click();
  await row(page, name).first().click();
  await expect(title(page, shown)).toBeVisible();
}

const CAR = 'ファミリーカー';
const CONTRACT = '遠隔操作アプリ';

test('車から契約を足し、契約と車を行き来し、期限に対象の名前が出る。つながらなくても付け外しできる', async ({
  page,
}) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { recoveryKey } = await signUp(page, 'e2e-511@example.com');
  await putProducts(page, recoveryKey, [
    blank('car', 'あおぞら号', { nickname: CAR }),
    blank('home', '架空の家'),
    blank('person', 'はなこの控え'),
    ...['洗濯機', '掃除機', '冷蔵庫', '炊飯器', '空気清浄機'].map((name) =>
      blank('product', `ほしぞら${name}`),
    ),
  ]);
  await page.reload();
  await open(page, CAR);
  const contracts = section(page, '関連する契約');
  await expect(contracts).toContainText('まだありません。');
  await look(page, '01-car-empty');

  // 車から足すと、対象が入っている
  await contracts.getByRole('link', { name: '契約を足す' }).click();
  await expect(title(page, '契約を登録')).toBeVisible();
  await expect(page.getByRole('list', { name: '選んだ対象' })).toContainText(CAR);
  const dueOn = await dayAfter(page, 20);
  await fill(page, { 名前: CONTRACT, 金額: '220', 次の更新日: dueOn });
  await button(page, 'くわしく入れる').click();
  await page.getByRole('radio', { name: '30 日前と 7 日前' }).check();
  await look(page, '02-new-contract');
  await pressReady(page, '保存する');
  await expect(title(page, CONTRACT)).toBeVisible();
  await sent(page);

  // 契約から車へ
  await expect(section(page, '対象')).toContainText(CAR);
  await look(page, '03-contract');
  await section(page, '対象').getByRole('link', { name: CAR }).click();
  await expect(title(page, CAR)).toBeVisible();
  await expect(contracts).toContainText('月あたり 220円');

  // 期限の画面では、対象の名前を添える
  await tab(page, '期限').click();
  await expect(page.getByText(`${CONTRACT}（${CAR}）`).first()).toBeVisible();
  await look(page, '04-deadlines');

  // 対象の呼び名で、契約が見つかる
  await tab(page, '一覧').click();
  await page.getByRole('searchbox', { name: '探す' }).fill('ふぁみりー');
  await expect(row(page, CONTRACT)).toBeVisible();
  await expect(row(page, '架空の家')).toHaveCount(0);
  await page.getByRole('searchbox', { name: '探す' }).fill('');
  await row(page, CONTRACT).click();

  // 編集で、キーボードだけで探して選ぶ。Enter で保存しない
  await pressReady(page, '編集');
  await button(page, '対象を変える').focus();
  await page.keyboard.press('Enter');
  await expect(choice(page, CAR)).toBeChecked();
  await expect(choice(page, 'はなこの控え')).toBeVisible();
  await look(page, '05-choices');
  // 幅を変えると、2 つ並べる画面が焦点を移す
  await button(page, '選び終わった').focus();
  await page.keyboard.press('Tab');
  const finder = page.getByRole('searchbox', { name: '対象を名前で探す' });
  await expect(finder).toBeFocused();
  await finder.pressSequentially('ほしぞら洗');
  await page.keyboard.press('Enter');
  await expect(title(page, '編集')).toBeVisible();
  await expect(choice(page, 'ほしぞら掃除機')).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(choice(page, 'ほしぞら洗濯機')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByText('2 件を選んでいます（10 件まで）。')).toBeVisible();
  await pressReady(page, '保存する');
  await expect(section(page, '対象').getByRole('listitem')).toHaveCount(2);
  await sent(page);
  await open(page, CAR);
  await expect(contracts).toContainText('ほか 1 件と合わせて');
  await look(page, '06-car');

  // つながらなくても、付け外しできる
  await page.context().setOffline(true);
  await contracts.getByRole('link', { name: CONTRACT }).click();
  await button(page, '編集').click();
  await button(page, '対象を変える').click();
  await choice(page, 'ほしぞら洗濯機').uncheck();
  await choice(page, '架空の家').check();
  await pressReady(page, '保存する');
  await expect(section(page, '対象')).toContainText('架空の家');
  await expect(section(page, '対象')).not.toContainText('ほしぞら洗濯機');
  await page.context().setOffline(false);
  await sent(page);

  // 手放す前に、続いている契約を知らせる
  await open(page, CAR);
  await pressReady(page, '手放した');
  await expect(page.getByText('続いている契約が 1 件あります。')).toBeVisible();
  await look(page, '07-dispose');
  await pressReady(page, '手放したものに移す');
  await expect(contracts.getByRole('link', { name: '契約を足す' })).toHaveCount(0);
  await contracts.getByRole('link', { name: CONTRACT }).click();
  await expect(section(page, '対象')).toContainText('手放した');

  // 消した対象は、そう出して、外せる
  await open(page, '架空の家');
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await expect(page.getByText('を消しました')).toBeVisible();
  await open(page, CONTRACT);
  await expect(section(page, '対象')).toContainText('消した対象');
  await look(page, '08-deleted-target');
  await pressReady(page, '消した対象を外す');
  await pressReady(page, '外す');
  await expect(section(page, '対象').getByRole('listitem')).toHaveCount(1);
  await sent(page);

  // 解約したものは、分けて出す
  await pressReady(page, '解約した');
  await pressReady(page, '解約済みにする');
  await section(page, '対象').getByRole('link').click();
  await expect(section(page, '解約した契約')).toContainText(CONTRACT);
  await look(page, '09-ended');
});

test('製品から消耗品を足し、「そろそろ買うもの」に対象が出る', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { recoveryKey } = await signUp(page, 'e2e-512@example.com');
  await putProducts(page, recoveryKey, [blank('product', 'ほしぞら洗濯機')]);
  await page.reload();
  await open(page, 'ほしぞら洗濯機');
  await section(page, '使う消耗品').getByRole('link', { name: '消耗品を足す' }).click();
  await expect(title(page, '消耗品を登録')).toBeVisible();
  await button(page, 'くわしく入れる').click();
  await fill(page, { 名前: 'みなもの洗剤', 買った日: await dayAfter(page, -60), 払った額: '500' });
  await pressReady(page, '保存する');
  await expect(title(page, 'みなもの洗剤')).toBeVisible();
  for (const days of [-40, -20]) {
    await pressReady(page, 'みなもの洗剤を買った');
    await fill(page, { 買った日: await dayAfter(page, days) });
    await pressReady(page, '記録する');
    await expect(page.getByText('に買ったことを記録しました。')).toBeFocused();
  }
  await sent(page);
  await tab(page, '期限').click();
  const soon = section(page, 'そろそろやること');
  await expect(soon).toContainText('みなもの洗剤（ほしぞら洗濯機）');
  // 送る文には、対象を添えない
  await button(page, '買うものを送る').click();
  await expect(soon.getByRole('checkbox', { name: 'みなもの洗剤', exact: true })).toBeVisible();
  await look(page, '10-soon');
  await open(page, 'ほしぞら洗濯機');
  await expect(section(page, '使う消耗品')).toContainText('次の目安');
  await look(page, '11-washer');
});

test('契約と車を別の保管庫へ移すと、切れるものを先に知らせ、移した先でつながる', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-513@example.com');
  const { page } = aoi;
  await putProducts(page, aoi.recoveryKey, [blank('car', 'あおぞら号', { nickname: CAR })]);
  await create(aoi, 'みどり家');
  await page.goto('/');
  await open(page, CAR);
  await section(page, '関連する契約').getByRole('link', { name: '契約を足す' }).click();
  await fill(page, { 名前: CONTRACT });
  // 保管庫を替えると、選んだ対象は外れる
  await page.getByRole('radio', { name: 'みどり家（共有）' }).check();
  await expect(page.getByRole('list', { name: '選んだ対象' })).toHaveCount(0);
  await page.getByRole('radio', { name: '自分（あなただけ）' }).check();
  await button(page, '対象を選ぶ').click();
  await choice(page, CAR).check();
  await pressReady(page, '保存する');
  await expect(section(page, '対象')).toContainText(CAR);
  await sent(page);

  const panel = page.getByRole('form', { name: '別の保管庫へ移す' });
  const choose = async () => {
    await pressReady(page, '別の保管庫へ移す');
    await panel.getByRole('radio', { name: 'みどり家（共有）' }).check();
  };
  await choose();
  await expect(panel).toContainText(`対象の「${CAR}」とのひも付けは外れます。`);
  await look(page, '12-move-contract');
  await panel.getByRole('button', { name: 'やめる' }).click();
  await section(page, '対象').getByRole('link', { name: CAR }).click();
  await choose();
  await expect(panel).toContainText(`続いている契約「${CONTRACT}」は移らず`);
  await look(page, '13-move-car');
  await panel.getByRole('button', { name: '移す', exact: true }).click();
  await expect(page.getByText('へ移しました。')).toBeVisible();
  await open(page, CONTRACT);
  await expect(section(page, '対象')).toContainText('見つからない対象');
  await choose();
  await expect(panel).not.toContainText('外れます');
  await panel.getByRole('button', { name: '移す', exact: true }).click();
  await expect(page.getByText('へ移しました。')).toBeVisible();
  await section(page, '対象').getByRole('link', { name: CAR }).click();
  await expect(section(page, '関連する契約')).toContainText(CONTRACT);
  expect(aoi.errors).toEqual([]);
  await page.context().close();
});

test('選べるものが多くても探せて、文字を大きくしてもはみ出さない', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 360, height: 844 });
  const { recoveryKey } = await signUp(page, 'e2e-514@example.com');
  const long = 'とても長い名前の架空の製品'.repeat(3);
  await putProducts(page, recoveryKey, [
    ...Array.from({ length: 34 }, (_, index) => blank('product', `製品 ${String(index + 10)}`)),
    blank('product', `${long}Abcdefghijklmnopqrstuvwxyz0123456789`.slice(0, 80)),
  ]);
  await page.reload();
  await startNew(page, '契約');
  await button(page, '対象を選ぶ').click();
  await expect(page.getByText('ほかに 5 件あります。名前で探してください。')).toBeVisible();
  for (let index = 10; index < 20; index += 1) await choice(page, `製品 ${String(index)}`).check();
  await expect(page.getByText('これより多くは選べません。')).toBeVisible();
  await expect(choice(page, '製品 20')).toBeDisabled();
  await choice(page, '製品 10').uncheck();
  await page.getByRole('searchbox', { name: '対象を名前で探す' }).fill('とても');
  await choice(page, 'とても').check();
  await button(page, '選び終わった').click();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await look(page, '14-large');
});
