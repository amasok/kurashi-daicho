// 画面の動きの、壊しにいく側の試験。素直な流れは e2e/motion.spec.ts。中身は架空のもの
import { type CDPSession, expect, type Locator, type Page, test } from '@playwright/test';
import { signUp } from './support/identity.ts';
import {
  add,
  button,
  fill,
  openDetails,
  pressReady,
  row,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';
import { admit, finish, found, person } from './support/household.ts';

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  contextOptions: { reducedMotion: 'no-preference' },
});

test.beforeEach(() => {
  test.setTimeout(180_000);
});

const home = (page: Page) => page.locator('#root > .home');
const sheet = (page: Page) => page.getByRole('dialog', { name: '登録' });
const choice = (page: Page) => title(page, '何を登録しますか');

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('ERR_INTERNET_DISCONNECTED')) {
      errors.push(message.text());
    }
  });
  return errors;
}

/** 写しも、動かしていた跡も残っていない */
async function still(page: Page): Promise<void> {
  await expect(page.locator('.motion-layer, .motion-fly, [data-flying]')).toHaveCount(0);
  await expect(page.locator('.cheer, .swipe-under')).toHaveCount(0);
  await expect(home(page)).not.toHaveAttribute('data-motion');
  await expect(page.locator('#root [inert]')).toHaveCount(0);
  await expect(page.locator('.home-content')).not.toHaveAttribute('style', /transform/);
}

async function freeze(page: Page): Promise<void> {
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- 後で `apply` で呼ぶ
    const animate = Element.prototype.animate;
    Object.assign(window, { animate });
    Element.prototype.animate = function (...input) {
      const animation = animate.apply(this, input);
      animation.pause();
      animation.currentTime = 120;
      return animation;
    };
  });
}
async function resume(page: Page): Promise<void> {
  await page.evaluate(() => {
    Element.prototype.animate = (window as unknown as { animate: Element['animate'] }).animate;
    for (const animation of document.getAnimations()) animation.play();
  });
}

const settled = (page: Page) =>
  expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);

/** `popstate` が届き、描き終わるまで待つ */
const traverse = (page: Page, delta: number) =>
  page.evaluate(async (by) => {
    const popped = new Promise((resolve) => {
      window.addEventListener('popstate', resolve, { once: true });
    });
    history.go(by);
    await popped;
    for (let frame = 0; frame < 2; frame += 1) await new Promise(requestAnimationFrame);
  }, delta);

const historyLength = (page: Page) => page.evaluate(() => history.length);
const path = (page: Page) => new URL(page.url()).pathname;

type Point = readonly [x: number, y: number];
class Finger {
  readonly client: CDPSession;
  constructor(client: CDPSession) {
    this.client = client;
  }
  static on = async (page: Page) => new Finger(await page.context().newCDPSession(page));
  send = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', ...at: Point[]) =>
    this.client.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: at.map(([x, y], id) => ({ x, y, id })),
    });
  async pull([x, y]: Point, [dx, dy]: Point): Promise<void> {
    await this.send('touchStart', [x, y]);
    for (let step = 1; step <= 8; step += 1) {
      await this.send('touchMove', [x + (dx * step) / 8, y + (dy * step) / 8]);
    }
  }
  async drop(page: Page): Promise<void> {
    await page.waitForFunction(
      (from) => performance.now() - from > 700,
      await page.evaluate(() => performance.now()),
    );
    await this.send('touchEnd');
  }
}

const middle = async (target: Locator): Promise<Point> => {
  const box = await target.boundingBox();
  if (!box) throw new Error('見えていない');
  return [box.x + box.width / 2, box.y + box.height / 2];
};

async function toList(page: Page): Promise<void> {
  await tab(page, '一覧').click();
}

test('端から払っている途中でブラウザの「戻る」を押しても、2 つは戻らない', async ({ page }) => {
  await signUp(page, 'e2e-271@example.com');
  const errors = watchErrors(page);
  await toList(page);
  await add(page, { 製品の名前: '架空の洗濯機' });
  const detail = path(page);
  await button(page, '編集').click();
  await expect(title(page, '編集')).toBeVisible();
  await still(page);
  const finger = await Finger.on(page);

  await finger.pull([8, 500], [120, 0]);
  await traverse(page, -1);
  await expect(title(page, '架空の洗濯機')).toBeVisible();
  // 指は離さないまま、しきい値を超えて離す
  await finger.send('touchMove', [260, 500]);
  await finger.send('touchMove', [300, 500]);
  await finger.drop(page);
  await settled(page);
  // ブラウザの「戻る」で 1 つ戻り済み。指を離した分まで戻っていなければ、もう 1 つ戻ると一覧
  await traverse(page, -1);
  await expect(page).toHaveURL(/\/list$/);
  await traverse(page, 1);
  expect(path(page)).toBe(detail);
  await still(page);

  // 取り残しがなく、次の払いも効く
  await finger.pull([8, 500], [250, 0]);
  await finger.drop(page);
  await expect(title(page, '一覧')).toBeVisible();
  await still(page);
  expect(errors).toEqual([]);
});

test('戻りかけと滑りの途中の「戻る」「進む」、幅と設定の変化で、跡が残らない', async ({ page }) => {
  await signUp(page, 'e2e-272@example.com');
  const errors = watchErrors(page);
  await toList(page);
  await add(page, { 製品の名前: '架空の炊飯器' });
  const detail = path(page);
  await still(page);
  const length = await historyLength(page);
  const finger = await Finger.on(page);

  // 手前で離して、戻っている途中
  await freeze(page);
  await finger.pull([8, 500], [110, 0]);
  await finger.drop(page);
  await traverse(page, -1);
  await resume(page);
  await expect(title(page, '一覧')).toBeVisible();
  await still(page);
  await traverse(page, 1);
  await still(page);

  // 超えて離した直後に「進む」
  await finger.pull([8, 500], [250, 0]);
  await finger.drop(page);
  await expect(title(page, '一覧')).toBeVisible();
  await traverse(page, 1);
  await expect(title(page, '架空の炊飯器')).toBeVisible();
  await still(page);
  expect(path(page)).toBe(detail);
  expect(await historyLength(page)).toBe(length);

  // 滑っている途中に、広い幅になる
  for (const act of ['戻る', '行'] as const) {
    await freeze(page);
    if (act === '戻る') await button(page, '戻る').click();
    else await row(page, '架空の炊飯器').click();
    await expect(page.locator('.motion-layer')).toHaveCount(1);
    // 裏の写しは、読み上げの木に出ない
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await page.setViewportSize({ width: 1200, height: 844 });
    await still(page);
    await resume(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await still(page);
  }

  // 滑っている途中に、動きを減らす設定になる
  await freeze(page);
  await button(page, '戻る').click();
  await expect(page.locator('.motion-layer')).toHaveCount(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await still(page);
  await resume(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await row(page, '架空の炊飯器').click();
  await still(page);

  // 払っている途中に、広い幅になる
  await finger.pull([8, 500], [150, 0]);
  await page.setViewportSize({ width: 1200, height: 844 });
  await still(page);
  await finger.send('touchCancel');
  await still(page);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(path(page)).toBe(detail);

  // 2 本目の指が触れたら、戻らない
  await finger.pull([8, 500], [250, 0]);
  await finger.send('touchStart', [258, 500], [200, 300]);
  await finger.send('touchEnd');
  await still(page);
  expect(path(page)).toBe(detail);
  expect(errors).toEqual([]);
});

test('入力の途中で端から払う。手前なら残り、超えれば「戻る」のボタンと同じ', async ({ page }) => {
  await signUp(page, 'e2e-280@example.com');
  const errors = watchErrors(page);
  await toList(page);
  const length = await historyLength(page);
  await startNew(page);
  await fill(page, { 製品の名前: '架空の掃除機' });
  const finger = await Finger.on(page);
  await finger.pull([8, 500], [110, 0]);
  await finger.drop(page);
  await still(page);
  await expect(page.getByLabel('製品の名前', { exact: true })).toHaveValue('架空の掃除機');

  await finger.pull([8, 500], [250, 0]);
  await finger.drop(page);
  await expect(sheet(page)).toBeVisible();
  await expect(choice(page)).toBeFocused();
  await settled(page);
  await still(page);
  expect(path(page)).toBe('/products/new');
  expect(await historyLength(page)).toBe(length + 1);
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(button(page, '登録')).toBeFocused();
  expect(path(page)).toBe('/list');

  // 詳細 →「直す」→ 払って戻る → もう一度戻る
  await add(page, { 製品の名前: '架空の掃除機' });
  const detail = path(page);
  await button(page, '編集').click();
  await expect(title(page, '編集')).toBeVisible();
  await still(page);
  await finger.pull([8, 500], [250, 0]);
  await finger.drop(page);
  await expect.poll(() => path(page)).toBe(detail);
  await still(page);
  await button(page, '戻る').click();
  await expect(title(page, '一覧')).toBeVisible();
  await still(page);
  expect(errors).toEqual([]);
});

test('シートは、Esc の連打・引いている途中の「戻る」・進む・幅の変化でも、1 つだけ閉じる', async ({
  page,
}) => {
  await signUp(page, 'e2e-273@example.com');
  const errors = watchErrors(page);
  await tab(page, '設定').click();
  await toList(page);
  const length = await historyLength(page);
  const open = async () => {
    await pressReady(page, '登録');
    await expect(choice(page)).toBeFocused();
    await settled(page);
  };
  const closed = async () => {
    await expect(sheet(page)).toHaveCount(0);
    await still(page);
    await settled(page);
    expect(path(page)).toBe('/list');
    expect(await historyLength(page)).toBe(length + 1);
  };

  // 上がっている途中に、Esc を 2 回
  await freeze(page);
  await pressReady(page, '登録');
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await resume(page);
  await closed();
  await expect(button(page, '登録')).toBeFocused();

  // つまみを引いている途中で「戻る」。指はそのあと離す
  const finger = await Finger.on(page);
  for (const distance of [60, 320]) {
    await open();
    const [x, y] = await middle(page.locator('.sheet-grip'));
    await finger.pull([x, y], [0, distance]);
    await traverse(page, -1);
    await finger.send('touchMove', [x, y + distance + 10]);
    await finger.drop(page);
    await closed();
  }

  // 同じ瞬間に「やめる」が 2 回届いても、戻るのは 1 つ
  await open();
  await button(page, 'やめる').evaluate((element: HTMLElement) => {
    element.click();
    element.click();
  });
  await closed();

  // 閉じた後の「進む」で、もう一度出て、閉じられる
  await traverse(page, 1);
  await expect(sheet(page)).toBeVisible();
  await settled(page);
  await button(page, 'やめる').click();
  await closed();

  // 2 本目の指が触れたら、閉じない
  await open();
  const [x, y] = await middle(page.locator('.sheet-grip'));
  await finger.pull([x, y], [0, 320]);
  await finger.send('touchStart', [x, y + 320], [100, 100]);
  await finger.send('touchEnd');
  await settled(page);
  await expect(sheet(page)).toBeVisible();
  expect((await middle(page.locator('.sheet-grip')))[1]).toBe(y);

  // 開いたまま広い幅にすると画面になり、狭くすると戻る。道も履歴も変わらない
  await page.setViewportSize({ width: 1200, height: 844 });
  await expect(sheet(page)).toHaveCount(0);
  await expect(choice(page)).toBeVisible();
  expect(path(page)).toBe('/products/new');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sheet(page)).toBeVisible();
  await settled(page);
  await still(page);
  expect(await historyLength(page)).toBe(length + 1);
  await page.keyboard.press('Escape');
  await closed();
  expect(errors).toEqual([]);
});

test('シート → 種類 →「戻る」→ 閉じる、の後も、一覧の縦の位置と履歴の数が変わらない', async ({
  page,
}) => {
  await signUp(page, 'e2e-274@example.com');
  const errors = watchErrors(page);
  await toList(page);
  for (let index = 1; index <= 10; index += 1) {
    await add(page, { 製品の名前: `架空の道具${String(index)}号` });
    await toList(page);
  }
  await expect(page.locator('.items a')).toHaveCount(10);
  await page.evaluate(async () => {
    window.scrollTo(0, 150);
    for (let frame = 0; frame < 2; frame += 1) await new Promise(requestAnimationFrame);
  });
  const place = await page.evaluate(() => window.scrollY);
  expect(place).toBeGreaterThan(0);
  const length = await historyLength(page);
  // Playwright の click は、先にボタンまで送ってしまうので、直に押す
  await button(page, '登録').dispatchEvent('click');
  await expect(sheet(page)).toBeVisible();
  await settled(page);
  expect(await page.evaluate(() => window.scrollY)).toBe(place);
  await page.getByRole('button', { name: /^製品/ }).click();
  await expect(title(page, '製品を登録')).toBeVisible();
  await still(page);
  await button(page, '戻る').click();
  await expect(sheet(page)).toBeVisible();
  await settled(page);
  await button(page, 'やめる').click();
  await expect(sheet(page)).toHaveCount(0);
  await still(page);
  expect(path(page)).toBe('/list');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(place);
  expect(await historyLength(page)).toBe(length + 1);
  expect(errors).toEqual([]);
});

const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);

test('メンテの行は、斜め・2 本目の指・続けての払いで記録せず、入力中のものを消さない', async ({
  page,
}) => {
  await signUp(page, 'e2e-275@example.com');
  const errors = watchErrors(page);
  await toList(page);
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: 'あおぞら号' });
  await pressReady(page, '保存する');
  await expect(title(page, 'あおぞら号')).toBeVisible();
  const detail = path(page);
  await tab(page, 'やることを足す').click();
  await page.getByRole('radio', { name: '洗車', exact: true }).check();
  const day = await dayBefore(page, 40);
  await fill(page, { 前にやった日: day });
  await still(page);
  const finger = await Finger.on(page);
  // 端から少しだけ払っても、ラジオボタンの選択と入力は残る
  await finger.pull([8, 500], [110, 0]);
  await expect(page.getByRole('radio', { name: '洗車', exact: true })).toHaveCount(1);
  await finger.drop(page);
  await still(page);
  await expect(page.getByRole('radio', { name: '洗車', exact: true })).toBeChecked();
  await expect(page.getByLabel('前にやった日', { exact: true })).toHaveValue(day);
  await pressReady(page, '保存する');
  await expect.poll(() => path(page)).toBe(detail);
  await sent(page);
  await still(page);

  const done = button(page, '洗車をやった');
  await done.scrollIntoViewIfNeeded();
  const name = page.locator('.care-tasks .item-text strong');
  const panel = button(page, '記録する');
  const from = async (): Promise<Point> => [60, (await middle(name))[1]];

  // 縦が勝つ斜め
  await finger.pull(await from(), [110, -140]);
  await finger.send('touchEnd');
  await still(page);
  await expect(panel).toHaveCount(0);
  expect(path(page)).toBe(detail);

  // 2 本目の指
  const [x, y] = await from();
  await finger.pull([x, y], [160, 0]);
  await finger.send('touchStart', [x + 160, y], [300, 200]);
  await finger.send('touchEnd');
  await still(page);
  await expect(panel).toHaveCount(0);

  await done.scrollIntoViewIfNeeded();
  await finger.pull(await from(), [160, 0]);
  await finger.send('touchEnd');
  await expect(panel).toBeVisible();
  await still(page);
  const date = page.getByLabel('やった日', { exact: true });
  const earlier = await dayBefore(page, 3);
  await date.fill(earlier);
  // 枠が開いている間の 2 回目は、何もしない
  await finger.pull(await from(), [160, 0]);
  await finger.send('touchEnd');
  await still(page);
  await expect(panel).toHaveCount(1);
  await expect(date).toHaveValue(earlier);
  await expect(page.getByText('やった記録 1 件を見る')).toBeVisible();
  expect(path(page)).toBe(detail);
  expect(errors).toEqual([]);
});

async function addDaily(page: Page, name: string): Promise<void> {
  await tab(page, '期限').click();
  await startNew(page, 'リマインダー');
  await page.getByLabel('やること', { exact: true }).fill(name);
  await page.getByRole('radio', { name: '毎日' }).check();
  await page.getByLabel('時', { exact: true }).selectOption('23');
  await page.getByLabel('分', { exact: true }).selectOption('45');
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await sent(page);
}

test('つながらない間の払いは 1 回だけ済みになり、2 行を続けて払うと 2 つとも済む', async ({
  page,
}) => {
  await signUp(page, 'e2e-277@example.com');
  const errors = watchErrors(page);
  await addDaily(page, '植木に水をやる');
  await addDaily(page, '花だんを見る');
  await addDaily(page, '窓をふく');
  await tab(page, '期限').click();
  const today = page.getByRole('region', { name: 'きょうのリマインダー' });
  await expect(today.getByRole('listitem')).toHaveCount(3);
  await still(page);
  const finger = await Finger.on(page);
  const swipe = async (name: string) => {
    const [, y] = await middle(today.getByRole('listitem').filter({ hasText: name }));
    await finger.pull([110, y], [160, 0]);
    await finger.send('touchEnd');
  };
  await page.context().setOffline(true);
  await expect(page.getByText('オフラインです')).toBeVisible();
  await freeze(page);
  await swipe('植木に水をやる');
  await expect(page.locator('.cheer')).toHaveCount(1);
  // 印の間に、もう一度同じ行を払っても、何も起きない
  await swipe('植木に水をやる');
  await expect(page.locator('.cheer')).toHaveCount(1);
  await tab(page, '一覧').click();
  await resume(page);
  await tab(page, '期限').click();
  await still(page);
  await expect(today.getByRole('listitem')).toHaveCount(2);
  await expect(today).not.toContainText('植木に水をやる');
  await page.context().setOffline(false);
  await sent(page);
  await expect(page.getByText('まだ送っていません')).toHaveCount(0);
  await page.reload();
  await expect(today.getByRole('listitem')).toHaveCount(2);
  await expect(today).not.toContainText('植木に水をやる');

  // 続けて (1 秒以内に) 2 行。払いは行を狙ってするので、どちらも済む
  await still(page);
  const [, first] = await middle(today.getByRole('listitem').nth(0));
  const [, second] = await middle(today.getByRole('listitem').nth(1));
  // 送り終わらない間に出る知らせで、行がずれると、払う相手が変わってしまう
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/reminder/signals/*/*/done', async (route) => {
    await held;
    await route.continue();
  });
  await freeze(page);
  for (const y of [first, second]) {
    await finger.pull([110, y], [160, 0]);
    await finger.send('touchEnd');
  }
  await expect(page.locator('.cheer')).toHaveCount(2);
  await expect(page.getByText('まだ送っていません')).toBeVisible();
  expect((await middle(today.getByRole('listitem').nth(1)))[1]).toBe(second);
  answer();
  await resume(page);
  await still(page);
  await expect(today).toHaveCount(0);
  await sent(page);
  await page.reload();
  await expect(tab(page, '期限')).toBeVisible();
  await expect(today).toHaveCount(0);
  expect(errors.filter((message) => !message.includes('Failed to load resource'))).toEqual([]);
});

test('見るだけの保管庫の行は、払っても何も出ず、記録もしない', async ({ browser }) => {
  const aoi = await person(browser, 'e2e-278@example.com');
  const sora = await person(browser, 'e2e-279@example.com');
  await found(aoi);
  await admit(aoi, sora, 'そら', { role: '見るだけ' });
  await aoi.page.goto('/');
  await toList(aoi.page);
  await startNew(aoi.page, '車');
  await openDetails(aoi.page);
  await fill(aoi.page, { 名前: '架空のワゴン' });
  await aoi.page.getByRole('radio', { name: 'みどり家' }).check();
  await pressReady(aoi.page, '保存する');
  await expect(title(aoi.page, '架空のワゴン')).toBeVisible();
  await tab(aoi.page, 'やることを足す').click();
  await aoi.page.getByRole('radio', { name: '洗車', exact: true }).check();
  await fill(aoi.page, { 前にやった日: await dayBefore(aoi.page, 400) });
  await pressReady(aoi.page, '保存する');
  await expect(button(aoi.page, '洗車をやった')).toBeVisible();
  await sent(aoi.page);

  const { page } = sora;
  const finger = await Finger.on(page);
  const swipe = async (name: Locator) => {
    await name.scrollIntoViewIfNeeded();
    const [, y] = await middle(name);
    await finger.pull([60, y], [180, 0]);
    await expect(page.locator('.swipe-under')).toHaveCount(0);
    await finger.send('touchEnd');
    await expect(button(page, '記録する')).toHaveCount(0);
  };
  await page.goto('/');
  // 期限の「そろそろやること」
  await swipe(page.getByRole('region', { name: 'そろそろやること' }).locator('strong').first());
  // 記録の画面のメンテの行
  await toList(page);
  await row(page, '架空のワゴン').click();
  await expect(title(page, '架空のワゴン')).toBeVisible();
  await still(page);
  await swipe(page.locator('.care-tasks .item-text strong'));
  await finish([aoi, sora]);
});
