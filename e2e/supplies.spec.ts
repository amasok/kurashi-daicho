// 消耗品の登録・「買った」・目安・値上がり・お金 (docs/supplies.md の S-2)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import type { CalendarDate, Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import {
  button,
  exportedJson,
  fill,
  hideAmounts,
  openDetails,
  pressReady,
  row,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';
import { putProducts } from './support/put-products.ts';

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

/** どの幅でもはみ出さないことを確かめ、SUPPLY_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string, widths = [320, 1200, 390]): Promise<void> {
  const directory = process.env.SUPPLY_SHOTS;
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.list-pane, .detail-pane, .field, .field-pair, .deadline, .soon-frame, .soon-row, .rows li, .button',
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
const records = (page: Page) => section(page, '買った記録').getByRole('listitem');
const frame = (page: Page) => section(page, 'そろそろやること');

/** 消耗品を登録し、はじめの買った記録まで入れる */
async function supply(
  page: Page,
  name: string,
  { quantity = '', unit = '', price = '', daysAgo = 0 },
): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, '消耗品');
  await openDetails(page);
  await fill(page, { 名前: name, 標準の量: quantity, 単位: unit });
  if (price) await fill(page, { 買った日: await dayBefore(page, daysAgo), 払った額: price });
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
}

/** 詳細で「買った」を押して記録する */
async function buy(page: Page, name: string, fields: Record<string, string> = {}): Promise<void> {
  const count = await records(page).count();
  await pressReady(page, `${name}を買った`);
  await fill(page, fields);
  await pressReady(page, '記録する');
  await expect(page.getByText('に買ったことを記録しました。')).toBeFocused();
  await expect(records(page)).toHaveCount(count + 1);
}

test('名前だけで登録し、買うたびに記録すると、目安と値上がりが出る', async ({ page }) => {
  await signUp(page, 'e2e-353@example.com');
  const errors = watchErrors(page);
  await startNew(page, '消耗品');
  await expect(page.getByLabel('標準の量')).toBeHidden();
  await fill(page, { 名前: 'みなもの柔軟剤' });
  await pressReady(page, '保存する');
  await expect(
    page.getByText('あと 2 回、買った日か家にある量を記録すると、目安が出ます。'),
  ).toBeVisible();
  // 期限も目安もなければ、枠ごと出さない。金額がなければ、「お金」も出さない
  await tab(page, '期限').click();
  await expect(frame(page)).toHaveCount(0);
  await expect(tab(page, 'お金')).toHaveCount(0);

  await tab(page, '一覧').click();
  await startNew(page, '消耗品');
  await openDetails(page);
  await fill(page, { 名前: 'ほしぞら洗剤', 標準の量: '1.5', 単位: 'kg' });
  await fill(page, { 買った日: await dayBefore(page, 90), 払った額: '1200' });
  await look(page, '01-new');
  await pressReady(page, '保存する');
  await expect(
    page.getByText('あと 1 回、買った日か家にある量を記録すると、目安が出ます。'),
  ).toBeVisible();
  await expect(records(page)).toContainText(['1.5 kg（1 kg あたり 800円）']);
  await look(page, '02-too-few');

  // 先の日付は断る。店とメモは畳んである
  await pressReady(page, 'ほしぞら洗剤を買った');
  await expect(page.getByText(/前に買ったのは/)).toBeFocused();
  await expect(page.getByLabel('払った額')).toHaveValue('1,200');
  await expect(page.getByLabel('量', { exact: true })).toHaveValue('1.5');
  await expect(page.getByLabel('店')).toBeHidden();
  await look(page, '03-bought');
  await fill(page, { 買った日: await dayBefore(page, -1) });
  await button(page, '記録する').click();
  await expect(page.getByText('買った日を、今日までの日付で入れてください。')).toBeVisible();
  await expect(page.getByLabel('買った日')).toBeFocused();
  await fill(page, { 買った日: await dayBefore(page, 58) });
  await page.getByText('店とメモを残す').click();
  await fill(page, { 店: 'みどり薬局', メモ: '特売の日' });
  await pressReady(page, '記録する');
  await expect(records(page)).toHaveCount(2);
  await expect(records(page).first()).toContainText('みどり薬局');
  await buy(page, 'ほしぞら洗剤', { 買った日: await dayBefore(page, 27), 払った額: '1500' });
  const outlook = section(page, '次に買う目安');
  await expect(outlook).toContainText('あと 5 日');
  await expect(outlook).toContainText('1 kg あたり 800円 → 1,000円（25% 高い）');
  await look(page, '04-detail');

  // 1 件ずつ直して消せる
  await records(page).first().getByRole('link').click();
  await fill(page, { 払った額: '1230' });
  await look(page, '05-edit-purchase');
  await pressReady(page, '保存する');
  await expect(records(page).first()).toContainText('1,230円');
  await expect(outlook).not.toContainText('値上がり');
  await records(page).last().getByRole('link').click();
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await expect(records(page)).toHaveCount(2);
  await sent(page);
  expect(errors).toEqual([]);
});

test('期限の画面の枠から 1 回押すだけで記録でき、黄色の帯には入らない', async ({ page }) => {
  await signUp(page, 'e2e-354@example.com');
  const errors = watchErrors(page);
  await supply(page, 'ほしぞら洗剤', { quantity: '1.5', unit: 'kg', price: '1200', daysAgo: 65 });
  await buy(page, 'ほしぞら洗剤', { 買った日: await dayBefore(page, 32) });
  await supply(page, 'かぜまち電池', { quantity: '20', unit: '本', price: '900', daysAgo: 58 });
  await buy(page, 'かぜまち電池', { 買った日: await dayBefore(page, 27) });
  await tab(page, '一覧').click();
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: 'うちの車', 次の車検: await dayBefore(page, -200) });
  await pressReady(page, '保存する');
  await sent(page);

  await tab(page, '期限').click();
  const rows = frame(page).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('ほしぞら洗剤');
  await expect(rows.nth(1)).toContainText('かぜまち電池');
  await expect(page.locator('.next')).toHaveCount(0);
  await look(page, '06-deadlines');

  await pressReady(page, 'かぜまち電池を買った');
  await look(page, '07-deadlines-bought');
  // 横に並ぶ幅を行き来すると、一覧は作り直される
  await pressReady(page, 'かぜまち電池を買った');
  await pressReady(page, '記録する');
  await expect(page.getByText('「かぜまち電池」を買ったことを記録しました。')).toBeFocused();
  await expect(rows).toHaveCount(1);
  await pressReady(page, 'ほしぞら洗剤を買った');
  await pressReady(page, '記録する');
  await expect(frame(page)).toHaveCount(0);
  await expect(page.getByText('「ほしぞら洗剤」を買ったことを記録しました。')).toBeFocused();
  await sent(page);

  // もう買わないと、一覧の下へ移り、取り消せる
  await tab(page, '一覧').click();
  await row(page, 'かぜまち電池').click();
  await expect(records(page)).toHaveCount(3);
  await pressReady(page, 'もう買わない');
  await pressReady(page, 'もう買わない');
  await expect(page.getByText('に、買うのをやめました')).toBeVisible();
  await expect(section(page, '次に買う目安')).toHaveCount(0);
  await look(page, '08-stopped');
  await pressReady(page, '一覧に戻す');
  await expect(section(page, '次に買う目安')).toBeVisible();
  await sent(page);
  expect(errors).toEqual([]);
});

test('消耗品だけでも「お金」に月の平均が出て、合計には足さない。隠すと数字が出ない', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-355@example.com');
  const errors = watchErrors(page);
  await supply(page, 'ほしぞら洗剤', { quantity: '1.7', unit: 'kg', price: '73451', daysAgo: 60 });
  await buy(page, 'ほしぞら洗剤', { 買った日: await dayBefore(page, 40) });
  await buy(page, 'ほしぞら洗剤', { 買った日: await dayBefore(page, 20), 払った額: '93917' });
  await sent(page);
  const detail = new URL(page.url()).pathname;
  const purchase = await records(page).first().getByRole('link').getAttribute('href');

  await tab(page, 'お金').click();
  await expect(page.locator('.totals dd')).toHaveText(['0円', '0円']);
  const spending = section(page, '消耗品（実績）');
  await expect(spending).toContainText(/月あたり [\d,]+円/);
  await expect(spending).toContainText('には足していません');
  await look(page, '09-money');

  await tab(page, '設定').click();
  await hideAmounts(page);
  // 払った額と、1 kg あたりの単価 (43,206円・55,245円)、月の平均、上がった割合 (28%)
  const hides = async () => {
    const text = await page.evaluate(() => {
      const values = Array.from(document.querySelectorAll('input'), ({ value }) => value);
      return [document.documentElement.outerHTML, document.body.textContent, ...values]
        .join('\n')
        .replaceAll(',', '');
    });
    expect(text, page.url()).not.toMatch(/73451|93917|43206|55245|\d\s*円|\d%[^"]*高い/);
  };
  for (const path of ['/money', '/', '/list', detail, purchase ?? '']) {
    await page.goto(path);
    await expect(
      page
        .getByText('•••円')
        .or(page.getByRole('searchbox'))
        .or(page.getByLabel('払った額'))
        .first(),
    ).toBeVisible();
    await hides();
    if (path === detail) {
      await expect(section(page, '次に買う目安')).toContainText('値上がりしています');
      await look(page, '10-detail-hidden');
      await pressReady(page, 'ほしぞら洗剤を買った');
      await expect(page.getByLabel('払った額')).toHaveValue('•••円');
      await hides();
    }
  }
  const saved = await exportedAfter(page, recoveryKey);
  expect(saved).toContain('73451');
  expect(errors).toEqual([]);
});

async function exportedAfter(page: Page, recoveryKey: string): Promise<string> {
  await page.goto('/settings/export');
  return exportedJson(page, recoveryKey);
}

test('オフラインの「買った」が、つながると送られる', async ({ context, page }) => {
  await signUp(page, 'e2e-356@example.com');
  await supply(page, 'ほしぞら洗剤', { price: '980', daysAgo: 30 });
  await sent(page);
  await context.setOffline(true);
  await buy(page, 'ほしぞら洗剤');
  await expect(page.locator('.waiting').first()).toBeVisible();
  const put = page.waitForResponse(
    (response) => response.request().method() === 'PUT' && response.ok(),
  );
  await context.setOffline(false);
  await put;
  await sent(page);
  await page.reload();
  await expect(records(page)).toHaveCount(2);
});

test('2 つのタブで開いていても、もう記録したことが分かる', async ({ context, page }) => {
  await signUp(page, 'e2e-357@example.com');
  await supply(page, 'ほしぞら洗剤', { price: '980', daysAgo: 30 });
  await sent(page);
  const other = await context.newPage();
  await other.goto(new URL(page.url()).pathname);
  await pressReady(other, 'ほしぞら洗剤を買った');
  await buy(page, 'ほしぞら洗剤');
  await expect(other.getByText('今日の分は、もう記録してあります。')).toBeVisible();
  await expect(other.getByText('ほかの画面か端末で変わっていました。')).toBeVisible();
  await expect(records(other)).toHaveCount(2);
});

test('「買った」で量だけを空にすると、標準の量で記録できる', async ({ page }) => {
  await signUp(page, 'e2e-365@example.com');
  await startNew(page, '消耗品');
  await openDetails(page);
  await fill(page, { 名前: 'ほしぞら洗剤', 標準の量: '1.5', 単位: 'kg' });
  await pressReady(page, '保存する');
  await expect(title(page, 'ほしぞら洗剤')).toBeVisible();
  await pressReady(page, 'ほしぞら洗剤を買った');
  await expect(page.getByText('量を空にすると、標準の量（1.5 kg）で記録します。')).toBeVisible();
  await fill(page, { 払った額: '1200', 量: '' });
  await pressReady(page, '記録する');
  await expect(page.getByText('に買ったことを記録しました。')).toBeVisible();
  await expect(records(page)).toContainText(['1.5 kg（1 kg あたり 800円）']);
});

/** `lastDaysAgo` 日前と、その 30 日前に買ったもの */
const boughtTwice = (name: string, lastDaysAgo: number, part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'supply', name, warranties: [], documents: [], editedAt: 1 },
  purchases: [lastDaysAgo + 30, lastDaysAgo].map((days) => ({
    id: crypto.randomUUID(),
    on: new Date(Date.now() - days * 864e5).toLocaleDateString('sv-SE') as CalendarDate,
    price: 98765,
  })),
  ...part,
});

test('買うものの名前だけを、選んで「共有」に渡す。取りやめ・失敗・共有のないブラウザ', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-502@example.com');
  const errors = watchErrors(page);
  // 共有の画面は OS のものなので、受け取った値と、返す結果だけを替える
  await page.addInitScript(() => {
    const shared = { given: [] as unknown[], copied: [] as string[], failure: '' };
    Object.assign(window, { shared });
    if (sessionStorage.getItem('unshareable') === null) {
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: (data: unknown) => {
          shared.given.push(data);
          return shared.failure
            ? Promise.reject(new DOMException('', shared.failure))
            : Promise.resolve();
        },
      });
    } else {
      Reflect.deleteProperty(Navigator.prototype, 'share');
    }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (text: string) => {
          if (shared.failure) return Promise.reject(new DOMException('', shared.failure));
          shared.copied.push(text);
          return Promise.resolve();
        },
      },
    });
  });
  interface Shared {
    given: unknown[];
    copied: string[];
    failure: string;
  }
  const shared = () => page.evaluate(() => (window as unknown as { shared: Shared }).shared);
  const failWith = (failure: string) =>
    page.evaluate((name) => {
      (window as unknown as { shared: Shared }).shared.failure = name;
    }, failure);
  const toggle = button(page, '買うものを送る');
  const names = frame(page).getByRole('checkbox');
  // 列の数が変わる幅をまたぐと、開いた枠は閉じる
  const narrow = [320, 390];
  const copied = page.getByText('コピーしました。送りたい所に貼り付けてください。');

  // メンテしかなければ、送るところを出さない
  await putProducts(page, recoveryKey, [
    {
      ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [] },
      editedAt: 1,
      care: [{ id: '000000000001', name: '洗車', every: 1, unit: 'month' }],
      careLog: [
        {
          ...{ id: '000000000011', taskId: '000000000001' },
          on: (await dayBefore(page, 33)) as CalendarDate,
        },
      ],
    },
  ]);
  await page.reload();
  await expect(frame(page)).toContainText('洗車');
  await expect(toggle).toHaveCount(0);

  await putProducts(page, recoveryKey, [
    boughtTwice('ほしぞら洗剤 1.5kg', 30, { nickname: 'ほしぞら\n洗剤' }),
    boughtTwice('みなもの柔軟剤', 29),
    boughtTwice('みなもの柔軟剤', 28),
    boughtTwice('架空のせっけん', 27),
    boughtTwice('とても長い名前の、架空の台所用アルコール除菌スプレー詰め替え用', 26),
  ]);
  await page.reload();
  // はじめは 3 件だけ見せるが、送る一覧には全部出す
  await expect(frame(page).getByRole('link')).toHaveCount(3);
  await toggle.click();
  await expect(names).toHaveCount(4);
  for (const box of await names.all()) await expect(box).toBeChecked();
  await look(page, '20-share', narrow);

  // 読むだけなので、つながっていなくても送れる
  await page.context().setOffline(true);
  await expect(page.getByText('オフラインです')).toBeVisible();
  await page.getByLabel('架空のせっけん').uncheck();

  // 取りやめたら、何も言わずに、選んだまま残す
  await failWith('AbortError');
  await button(page, '送る').click();
  await expect.poll(async () => (await shared()).given.length).toBe(1);
  await expect(page.getByLabel('架空のせっけん')).not.toBeChecked();
  await expect(frame(page).getByRole('status')).toHaveText('');
  await expect(button(page, 'コピー')).toHaveCount(0);

  // ほかの失敗では、コピーを勧める
  await failWith('NotAllowedError');
  await button(page, '送る').click();
  await expect(page.getByText('共有できませんでした。')).toBeVisible();
  await look(page, '21-share-failed', narrow);
  const text =
    'ほしぞら 洗剤\nみなもの柔軟剤\nとても長い名前の、架空の台所用アルコール除菌スプレー詰め替え用';
  await button(page, 'コピー').click();
  await expect(page.getByLabel('送る文')).toHaveValue(text);
  await look(page, '22-copy-failed', narrow);
  await failWith('');
  await button(page, 'コピー').click();
  await expect(copied).toBeVisible();
  expect((await shared()).copied).toEqual([text]);

  // 送れたら閉じて、押したボタンに戻す。渡すのは文だけで、URL も題も付けない
  await button(page, '送る').click();
  await expect(names).toHaveCount(0);
  await expect(toggle).toBeFocused();
  expect((await shared()).given).toEqual([{ text }, { text }, { text }]);
  await page.context().setOffline(false);

  // 共有のないブラウザでは、はじめからコピー。1 つも選ばなければ、渡さない
  await page.evaluate(() => {
    sessionStorage.setItem('unshareable', '1');
  });
  await page.reload();
  await toggle.click();
  await expect(button(page, 'コピー')).toBeVisible();
  await expect(button(page, '送る')).toHaveCount(0);
  for (const box of await names.all()) await box.uncheck();
  await expect(page.getByText('送るものに、1 つ以上印を付けてください。')).toBeVisible();
  await button(page, 'コピー').click({ force: true });
  await names.last().check();
  await button(page, 'コピー').click();
  await expect(copied).toBeVisible();
  await look(page, '23-copy', narrow);
  await page.setViewportSize({ width: 1200, height: 844 });
  await toggle.click();
  await expect(names).toHaveCount(4);
  await look(page, '24-wide', [1200]);
  expect((await shared()).copied).toEqual([
    'とても長い名前の、架空の台所用アルコール除菌スプレー詰め替え用',
  ]);
  // つながらない間の、通信の失敗は数えない
  expect(errors.filter((text) => !text.includes('ERR_INTERNET_DISCONNECTED'))).toEqual([]);
});
