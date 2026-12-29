// 車と家のメンテ・「やった」・期限の枠・車両情報・お金 (docs/care.md の C-2)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import {
  button,
  exportedJson,
  fill,
  openDetails,
  pressReady,
  row,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/**
 * どの幅でもはみ出さないことを確かめ、CARE_SHOTS に置き場所を渡したときだけ、写真を撮る
 * @param open 幅を替えると閉じる枠を、幅ごとに開き直す
 */
async function look(page: Page, name: string, open?: () => Promise<void>): Promise<void> {
  const directory = process.env.CARE_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await open?.();
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.list-pane, .detail-pane, .field, .field-pair, .soon-frame, .soon-row, .care-tasks, .facts, .rows li, .button, .chips label',
        ),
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

const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const care = (page: Page) => section(page, 'メンテ');
const frame = (page: Page) => section(page, 'そろそろやること');
/** 目安まで読み上げるので、名前のはじめだけで探す */
const edit = (page: Page, name: string) =>
  page.getByRole('link', { name: new RegExp(`^${name} ?を直す`) });
const summary = (page: Page) => care(page).getByText(/^やった記録 \d+ 件を見る$/);

async function register(page: Page, kind: string, fields: Record<string, string>): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, kind);
  if (Object.keys(fields).length > 1) await openDetails(page);
  await fill(page, fields);
  await pressReady(page, '保存する');
  await expect(title(page, fields['名前'] ?? '')).toBeVisible();
}

/** 詳細から、やることを 1 つ足す */
async function addTask(page: Page, fields: Record<string, string>, example?: string) {
  await tab(page, 'やることを足す').click();
  if (example) await page.getByRole('radio', { name: example, exact: true }).check();
  await fill(page, fields);
  await pressReady(page, '保存する');
  await expect(care(page)).toBeVisible();
}

async function done(page: Page, name: string, fields: Record<string, string> = {}): Promise<void> {
  await pressReady(page, `${name}をやった`);
  await fill(page, fields);
  await pressReady(page, '記録する');
  await expect(page.getByText(/をやったことを記録しました。/)).toBeFocused();
}

/** 期限の枠に、メンテ 2 つと消耗品 1 つを並べる */
async function threeSoon(page: Page): Promise<void> {
  await register(page, '車', { 名前: 'あおぞら号', 次の車検: await dayBefore(page, -200) });
  await addTask(page, { 前にやった日: await dayBefore(page, 40) }, '洗車');
  await addTask(page, { 前にやった日: await dayBefore(page, 182) }, 'タイヤの入れ替え');
  await register(page, '消耗品', {
    名前: 'ほしぞら洗剤',
    買った日: await dayBefore(page, 58),
    払った額: '1200',
  });
  await pressReady(page, 'ほしぞら洗剤を買った');
  await fill(page, { 買った日: await dayBefore(page, 28) });
  await pressReady(page, '記録する');
  await expect(page.getByText('に買ったことを記録しました。')).toBeFocused();
  await sent(page);
}

test('同じ日にもう 1 回「やった」を記録しても、結果へフォーカスが移る。期限の枠でも同じ', async ({
  page,
}) => {
  await signUp(page, 'e2e-377@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'あおぞら号' });
  await addTask(page, { やること: 'ガラスの撥水' });
  await done(page, 'ガラスの撥水');
  await pressReady(page, 'ガラスの撥水をやった');
  // 前の知らせを残すと、同じ文では読み上げられず、フォーカスも移らない
  await expect(page.getByText(/をやったことを記録しました。/)).toHaveCount(0);
  await pressReady(page, '記録する');
  await expect(page.getByText(/をやったことを記録しました。/)).toBeFocused();
  await expect(summary(page)).toHaveText('やった記録 2 件を見る');

  // 古い日付で記録すると、目安は近いままなので、期限の枠に残る
  const old = { やった日: await dayBefore(page, 40) };
  await addTask(page, { 前にやった日: await dayBefore(page, 50) }, '洗車');
  await tab(page, '期限').click();
  await done(page, 'あおぞら号の洗車', old);
  await done(page, 'あおぞら号の洗車', old);
  expect(errors).toEqual([]);
});

test('候補から選んで足し、「やった」を押すと、目安と最後の日が出る。1 件ずつ直して消せる', async ({
  page,
}) => {
  await signUp(page, 'e2e-370@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'あおぞら号' });
  await expect(care(page)).toContainText('次の目安を出せます');
  await look(page, '01-car-empty');

  await tab(page, 'やることを足す').click();
  await expect(title(page, 'メンテを足す')).toBeVisible();
  await page.getByRole('radio', { name: 'オイル交換', exact: true }).check();
  await expect(page.getByLabel('やること', { exact: true })).toHaveValue('オイル交換');
  await expect(page.getByLabel('間隔', { exact: true })).toHaveValue('6');
  await expect(page.getByLabel('走行距離の間隔（km）')).toHaveValue('5,000');
  await expect(page.getByText('はじめに入る間隔は目安です。')).toBeVisible();
  await expect(page.getByRole('radio', { name: '知らせる', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '7 日前' })).toBeChecked();
  await look(page, '02-add-task');
  await fill(page, { 前にやった日: await dayBefore(page, 100) });
  await pressReady(page, '保存する');
  await expect(care(page)).toContainText(/あと \d+ 日/);
  await expect(care(page)).toContainText('最後にやった日');

  // 短い間隔のものは、初めは知らせない。選んだ候補は、もう出さない
  await tab(page, 'やることを足す').click();
  await expect(page.getByRole('radio', { name: 'オイル交換', exact: true })).toHaveCount(0);
  await page.getByRole('radio', { name: '洗車', exact: true }).check();
  await expect(page.getByRole('radio', { name: '知らせない', exact: true })).toBeChecked();
  await pressReady(page, '保存する');
  await expect(care(page)).toContainText('1 回記録すると、目安が出ます');
  await addTask(page, { やること: 'ガラスの撥水' });
  await expect(care(page)).toContainText('目安なし');

  // 1 回押すだけで、今日の日付で済む
  await done(page, '洗車');
  await expect(care(page).getByRole('listitem').filter({ hasText: '洗車' })).toContainText('あと');

  // 先の日付は断る。つじつまの合わない距離は、確かめて続けられる
  await done(page, 'オイル交換', {
    やった日: await dayBefore(page, 60),
    払った額: '5480',
    '走行距離（km）': '45210',
  });
  await pressReady(page, 'オイル交換をやった');
  await expect(page.getByLabel('払った額')).toHaveValue('5,480');
  await fill(page, { やった日: await dayBefore(page, -1) });
  await button(page, '記録する').click();
  await expect(page.getByText('やった日を、今日までの日付で入れてください。')).toBeVisible();
  await fill(page, { やった日: await dayBefore(page, 0), '走行距離（km）': '4530' });
  await button(page, '記録する').click();
  await expect(page.getByText(/45,210 km）と、つじつまが合いません/)).toBeVisible();
  await expect(page.getByLabel('走行距離（km）')).toBeFocused();
  await fill(page, { '走行距離（km）': '46530' });
  await page.getByText('店とメモを残す').click();
  await fill(page, { 店: 'みどり整備', メモ: 'フィルターも' });
  await pressReady(page, '記録する');
  await expect(page.getByText(/をやったことを記録しました。/)).toBeFocused();

  await summary(page).click();
  const records = care(page).locator('.rows').getByRole('listitem');
  await expect(records).toHaveCount(4);
  await expect(records.filter({ hasText: 'みどり整備' })).toContainText('46,530 km');
  await look(page, '03-car-detail');
  await records.filter({ hasText: 'みどり整備' }).getByRole('link').click();
  await fill(page, { '走行距離（km）': '1' });
  await pressReady(page, '保存する');
  await expect(page.getByText(/つじつまが合いません/)).toBeVisible();
  await look(page, '04-record-asked');
  await pressReady(page, 'このまま保存する');
  await summary(page).click();
  await records.filter({ hasText: 'みどり整備' }).getByRole('link').click();
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await summary(page).click();
  await expect(records).toHaveCount(3);

  // やることを消すと、記録も消える
  await edit(page, 'オイル交換').click();
  await pressReady(page, 'このメンテを消す');
  await expect(page.getByText('やった記録 2 件も一緒に消えます。')).toBeVisible();
  await pressReady(page, '消す');
  await expect(care(page)).not.toContainText('オイル交換');
  await sent(page);
  expect(errors).toEqual([]);
});

test('「やった」の枠は、どの幅でも収まる。知らせる日を、やることごとに変えられる', async ({
  page,
}) => {
  await signUp(page, 'e2e-371@example.com');
  await register(page, '車', { 名前: 'あおぞら号' });
  await addTask(page, { 前にやった日: await dayBefore(page, 200) }, 'オイル交換');
  await look(page, '05-done-panel', async () => {
    if (await button(page, 'オイル交換をやった').isVisible()) {
      await pressReady(page, 'オイル交換をやった');
    }
    const more = page.locator('.entry-panel details');
    if ((await more.getAttribute('open')) === null) await more.locator('summary').click();
    await expect(page.getByLabel('店')).toBeVisible();
  });
  await button(page, 'やめる').click();
  await edit(page, 'オイル交換').click();
  await page.getByRole('checkbox', { name: '30 日前' }).check();
  await pressReady(page, '保存する');
  await edit(page, 'オイル交換').click();
  await expect(page.getByRole('checkbox', { name: '30 日前' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '7 日前' })).toBeChecked();
  await page.getByRole('radio', { name: '知らせない', exact: true }).check();
  await look(page, '06-edit-task');
  await pressReady(page, '保存する');
  await edit(page, 'オイル交換').click();
  await expect(page.getByRole('radio', { name: '知らせない', exact: true })).toBeChecked();
});

test('期限の枠に、買うものとメンテが近い順に並び、その場で記録できる。黄色の帯には入らない', async ({
  page,
}) => {
  await signUp(page, 'e2e-372@example.com');
  const errors = watchErrors(page);
  await threeSoon(page);
  await tab(page, '期限').click();
  const rows = frame(page).getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('洗車');
  await expect(rows.filter({ hasText: 'ほしぞら洗剤' })).toHaveCount(1);
  await expect(page.locator('.next')).toHaveCount(0);
  await look(page, '07-frame');
  await look(page, '08-frame-done', async () => {
    if (await button(page, 'あおぞら号の洗車をやった').isVisible()) {
      await pressReady(page, 'あおぞら号の洗車をやった');
    }
    await expect(page.getByLabel('やった日')).toBeVisible();
  });
  await pressReady(page, '記録する');
  await expect(
    page.getByText('「あおぞら号」の「洗車」をやったことを記録しました。'),
  ).toBeFocused();
  await expect(rows).toHaveCount(2);
  await pressReady(page, 'ほしぞら洗剤を買った');
  await pressReady(page, '記録する');
  await expect(rows).toHaveCount(1);
  await sent(page);

  // やることの名前でも探せる
  await page.getByRole('searchbox').fill('タイヤの入れ替え');
  await expect(row(page, 'あおぞら号')).toBeVisible();
  expect(errors).toEqual([]);
});

test('洗車のように回数の多いものが並びすぎても、3 件までにして畳む', async ({ page }) => {
  await signUp(page, 'e2e-373@example.com');
  for (const name of ['あおぞら号', 'ゆうやけ号']) {
    await register(page, '車', { 名前: name, 次の車検: await dayBefore(page, -200) });
    await addTask(page, { 前にやった日: await dayBefore(page, 40) }, '洗車');
    await addTask(page, { 前にやった日: await dayBefore(page, 400) }, 'ワイパー');
    await addTask(page, { 前にやった日: await dayBefore(page, 190) }, 'タイヤの入れ替え');
  }
  await sent(page);
  await tab(page, '期限').click();
  const rows = frame(page).getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await look(page, '09-frame-many');
  await button(page, 'ほかの 3 件も見る').click();
  await expect(rows).toHaveCount(6);
  // 開いている枠は、畳んでも消えない
  const last = rows.last().getByRole('button', { name: /をやった$/ });
  await expect(last).toHaveAttribute('aria-disabled', 'false');
  await last.click();
  await fill(page, { 払った額: '1200' });
  await button(page, '近いものだけにする').click();
  await expect(rows).toHaveCount(4);
  await expect(page.getByLabel('払った額')).toHaveValue('1,200');
  await button(page, 'やめる').click();
  await expect(rows).toHaveCount(3);
  await button(page, 'ほかの 3 件も見る').click();
  await button(page, '近いものだけにする').click();
  await expect(rows).toHaveCount(3);
});

test('車両情報を 1 つの画面で入れて直す。番号は分けて置き、書き出しには入り、検索では見つけない', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-374@example.com');
  const errors = watchErrors(page);
  await register(page, '車', { 名前: 'あおぞら号', 購入日: await dayBefore(page, 400) });
  await tab(page, '車両情報を入れる').click();
  await fill(page, {
    ...{ タイヤのサイズ: '155/65R14', オイルの粘度: '0W-20', 'オイルの量（L）': '3.5' },
    ...{ 'タンクの容量（L）': '42', 初度登録: '令和5年4月', グレード: 'そら', 色: 'あお' },
    '買ったときの走行距離（km）': '40000',
    ...{ ナンバー: '架空 300 あ 00-01', 車台番号: 'KAKU-0000001' },
  });
  await page.getByLabel('燃料').selectOption('レギュラー');
  await expect(
    page.getByText('エージェントには見せません。メモや書類の名前に書いた番号は見えます。'),
  ).toBeVisible();
  await look(page, '10-vehicle-form');
  await fill(page, { '買ったときの走行距離（km）': '4万' });
  await button(page, '保存する').click();
  await expect(page.getByText(/走行距離は、「45210」のように/)).toBeVisible();
  await fill(page, { '買ったときの走行距離（km）': '40000' });
  await pressReady(page, '保存する');
  const vehicle = section(page, '車両情報');
  await expect(vehicle).toContainText('2023年4月');
  await expect(vehicle).toContainText('架空 300 あ 00-01');
  await expect(vehicle).not.toContainText('バッテリーの型');
  await addTask(page, {}, 'オイル交換');
  await done(page, 'オイル交換', { '走行距離（km）': '46530' });
  await expect(vehicle).toContainText('6,530 km');
  await look(page, '11-vehicle-detail');

  await tab(page, '車両情報を直す').click();
  await expect(page.getByLabel('初度登録')).toHaveValue('2023年4月');
  await fill(page, { 色: '' });
  await pressReady(page, '保存する');
  await expect(vehicle).not.toContainText('あお');
  await sent(page);
  await tab(page, '一覧').click();
  await page.getByRole('searchbox').fill('KAKU');
  await expect(row(page, 'あおぞら号')).toHaveCount(0);
  await page.goto('/settings/export');
  expect(await exportedJson(page, recoveryKey)).toContain('KAKU-0000001');
  expect(errors).toEqual([]);
});

test('お金に「メンテ（実績）」が出て、合計には足さない。金額を隠すと、どこにも出ない', async ({
  page,
}) => {
  await signUp(page, 'e2e-375@example.com');
  const errors = watchErrors(page);
  await register(page, '家', { 名前: 'みなも荘' });
  await addTask(page, { 前にやった日: await dayBefore(page, 300) }, '換気扇');
  await done(page, '換気扇', { 払った額: '73451' });
  await sent(page);
  const detail = new URL(page.url()).pathname;
  await summary(page).click();
  const record = await care(page).locator('.rows a').first().getAttribute('href');
  await tab(page, 'お金').click();
  await expect(page.locator('.totals dd')).toHaveText(['0円', '0円']);
  const spending = section(page, 'メンテ（実績）');
  await expect(spending).toContainText('73,451円');
  await expect(spending).toContainText('には足していません');
  await look(page, '12-money');

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: '金額を隠す' }).click();
  for (const path of ['/money', detail, record ?? '']) {
    await page.goto(path);
    if (path === detail) {
      await summary(page).click();
      await pressReady(page, '換気扇をやった');
    }
    await expect(page.getByText('•••円').or(page.getByLabel('払った額')).first()).toBeVisible();
    const text = await page.evaluate(() => {
      const values = Array.from(document.querySelectorAll('input'), ({ value }) => value);
      return [document.documentElement.outerHTML, ...values].join('\n').replaceAll(',', '');
    });
    expect(text, path).not.toContain('73451');
  }
  expect(errors).toEqual([]);
});

test('オフラインの「やった」が、つながると送られる。2 つのタブで押しても 1 回分になる', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-376@example.com');
  await register(page, '家', { 名前: 'みなも荘' });
  await addTask(page, { 前にやった日: await dayBefore(page, 200) }, '換気扇');
  await sent(page);
  const other = await context.newPage();
  await other.goto(new URL(page.url()).pathname);
  await pressReady(other, '換気扇をやった');
  await context.setOffline(true);
  await done(page, '換気扇');
  await expect(page.locator('.waiting').first()).toBeVisible();
  await expect(other.getByText('今日の分は、もう記録してあります。')).toBeVisible();
  await expect(other.getByText('ほかの画面か端末で変わっていました。')).toBeVisible();
  // どちらのタブが送ってもよい
  const put = context.waitForEvent(
    'response',
    (response) => response.request().method() === 'PUT' && response.ok(),
  );
  await context.setOffline(false);
  await put;
  await sent(page);
  await page.reload();
  await expect(summary(page)).toHaveText('やった記録 2 件を見る');
});
