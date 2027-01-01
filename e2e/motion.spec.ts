// 画面の動き (docs/design.md の「画面の動き」)。ほかの試験では、動きを止めてある。中身は架空のもの
import { type CDPSession, expect, type Locator, type Page, test } from '@playwright/test';
import { signUp } from './support/identity.ts';
import { draw, pick } from './support/photos.ts';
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

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  contextOptions: { reducedMotion: 'no-preference' },
});

test.beforeEach(() => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
});

const layer = (page: Page) => page.locator('.motion-layer');
const home = (page: Page) => page.locator('#root > .home');
const sheet = (page: Page) => page.getByRole('dialog', { name: '登録' });
const choice = (page: Page) => title(page, '何を登録しますか');

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/** 動き終わって、写しも、動かしていた跡も残っていない */
async function still(page: Page): Promise<void> {
  await expect(page.locator('.motion-layer, .motion-fly, .cheer, [data-flying]')).toHaveCount(0);
  await expect(home(page)).not.toHaveAttribute('data-motion');
  await expect(page.locator('.home-content')).not.toHaveAttribute('style', /transform/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
}

/** 描くまで待つ。縦の位置が変わってすぐに移ると、ブラウザが履歴に残さないことがある */
const drawn = (page: Page) =>
  page.evaluate(async () => {
    for (let frame = 0; frame < 2; frame += 1) await new Promise(requestAnimationFrame);
  });

/** 動きを途中で止めて、置いておく。`resume` で続ける */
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

const shifts = (page: Page) =>
  page.evaluate(() => {
    const x = (selector: string) => {
      const element = document.querySelector(selector);
      return element && new DOMMatrix(getComputedStyle(element).transform).m41;
    };
    return { live: x('#root .home-content'), copy: x('.motion-view'), fly: x('.motion-fly') };
  });

type Point = readonly [x: number, y: number];
class Finger {
  readonly client: CDPSession;
  constructor(client: CDPSession) {
    this.client = client;
  }
  static on = async (page: Page) => new Finger(await page.context().newCDPSession(page));
  send = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', at?: Point) =>
    this.client.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: at ? [{ x: at[0], y: at[1] }] : [],
    });
  /** 触ってから動かし、離さずにおく */
  async pull([x, y]: Point, [dx, dy]: Point): Promise<void> {
    await this.send('touchStart', [x, y]);
    for (let step = 1; step <= 8; step += 1) {
      await this.send('touchMove', [x + (dx * step) / 8, y + (dy * step) / 8]);
    }
  }
  /** ゆっくり払ったことにする。速く払ったとみなされないように、間を空ける */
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

async function shoot(page: Page, name: string): Promise<void> {
  const directory = process.env.MOTION_SHOTS;
  if (directory) await page.screenshot({ path: `${directory}/${name}.png` });
}

test('行を開くと右から滑り、戻ると逆に動く。続けて押しても 1 つだけ開く', async ({ page }) => {
  await signUp(page, 'e2e-288@example.com');
  const errors = watchErrors(page);
  await add(page, { 製品の名前: '架空の洗濯機' });
  await add2(page, '架空の炊飯器');
  await still(page);

  await freeze(page);
  await row(page, '架空の洗濯機').click();
  await expect(layer(page)).toHaveCount(1);
  await expect(page.locator('.motion-fly')).toHaveCount(1);
  const moving = await shifts(page);
  expect(moving.live).toBeGreaterThan(0);
  expect(moving.live).toBeLessThan(390);
  expect(moving.copy).toBeLessThan(0);
  // 裏の写しは、押すことも読み上げることもできない
  await expect(layer(page)).toHaveAttribute('inert', '');
  await expect(layer(page)).toHaveAttribute('aria-hidden', 'true');
  await expect(title(page, '架空の洗濯機')).toBeFocused();
  await shoot(page, '01-open-half-390');
  // 動いている間に押しても、何も起きない
  await page.mouse.click(200, 400);
  await page.mouse.click(30, 34);
  expect(new URL(page.url()).pathname).toMatch(/^\/products\/[0-9a-f-]{36}$/);
  await resume(page);
  await still(page);
  await shoot(page, '02-open-end-390');

  await freeze(page);
  await button(page, '戻る').click();
  await expect(page.locator('.motion-fly')).toHaveCount(1);
  const returning = await shifts(page);
  expect(returning.live).toBeLessThan(0);
  expect(returning.copy).toBeGreaterThan(0);
  await shoot(page, '03-back-half-390');
  await resume(page);
  await still(page);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();

  // 押した直後に「戻る」と「進む」を続けても、途中の画面が残らない
  await row(page, '架空の洗濯機').dblclick();
  await expect(title(page, '架空の洗濯機')).toBeVisible();
  await page.evaluate(() => {
    history.back();
  });
  await expect(title(page, '一覧')).toBeVisible();
  await page.evaluate(() => {
    history.forward();
  });
  await expect(title(page, '架空の洗濯機')).toBeVisible();
  // 「戻る」を続けて押しても、2 つは戻らない
  await button(page, '編集').click();
  await expect(title(page, '編集')).toBeVisible();
  await still(page);
  await page.evaluate(() => {
    const back = document.querySelector<HTMLElement>('.back-bar button');
    back?.click();
    back?.click();
  });
  await expect(title(page, '架空の洗濯機')).toBeVisible();
  await still(page);
  expect(errors).toEqual([]);
});

/** 一覧に戻ってから、もう 1 つ足して、一覧に戻る */
async function add2(page: Page, name: string): Promise<void> {
  await tab(page, '一覧').click();
  await add(page, { 製品の名前: name });
  await tab(page, '一覧').click();
  await expect(row(page, name)).toBeVisible();
}

test('タブの切り替えは滑らせず、設定の中は進む・戻るでそろえる', async ({ page }) => {
  await signUp(page, 'e2e-289@example.com');
  await add2(page, '架空の炊飯器');
  await still(page);
  await freeze(page);
  await tab(page, '設定').click();
  await expect(title(page, '設定')).toBeVisible();
  await expect(layer(page)).toHaveCount(0);
  await page.getByRole('link', { name: /ログインと鍵/ }).click();
  await expect(home(page)).toHaveAttribute('data-motion', 'forward');
  await resume(page);
  await still(page);
  await freeze(page);
  // 履歴の上では進んでいるが、動きは戻る
  await button(page, '戻る').click();
  await expect(home(page)).toHaveAttribute('data-motion', 'back');
  await resume(page);
  await still(page);
  await expect(title(page, '設定')).toBeVisible();
});

test('左の端から払うと指について動き、手前で離すと残り、超えると戻る', async ({ page }) => {
  await signUp(page, 'e2e-290@example.com');
  const errors = watchErrors(page);
  for (let index = 1; index <= 12; index += 1) {
    await tab(page, '一覧').click();
    await add(page, { 製品の名前: `架空の道具${String(index)}号` });
  }
  await tab(page, '一覧').click();
  const last = page.locator('.items a').nth(6);
  await expect(last).toBeVisible();
  await page.evaluate(() => {
    window.scrollTo(0, 120);
  });
  await drawn(page);
  // 動きがないときに戻る位置と比べる
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await last.click();
  await button(page, '戻る').click();
  await expect(title(page, '一覧')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const place = await page.evaluate(() => window.scrollY);
  await drawn(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await last.click();
  await expect(button(page, '編集')).toBeVisible();
  await still(page);
  const opened = page.url();
  const finger = await Finger.on(page);

  // しきい値の手前
  await finger.pull([8, 500], [110, 4]);
  await expect.poll(async () => (await shifts(page)).live).toBeGreaterThan(90);
  await expect(page.locator('.motion-page .items')).toBeVisible();
  await shoot(page, '04-edge-half-390');
  await finger.drop(page);
  await still(page);
  expect(page.url()).toBe(opened);

  // 途中で、OS などに取り上げられた
  await finger.pull([8, 500], [250, 0]);
  await finger.send('touchCancel');
  await still(page);
  expect(page.url()).toBe(opened);

  // 縦に送ったとき
  await finger.pull([8, 600], [30, -200]);
  await finger.send('touchEnd');
  await still(page);
  expect(page.url()).toBe(opened);

  // 端でない所から
  await finger.pull([120, 500], [240, 0]);
  await finger.send('touchEnd');
  await still(page);
  expect(page.url()).toBe(opened);

  await finger.pull([8, 500], [200, 0]);
  await finger.drop(page);
  await expect(title(page, '一覧')).toBeVisible();
  await still(page);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(place);

  // 直す画面でも、1 つだけ戻る。入力欄からは拾わない
  await last.click();
  await button(page, '編集').click();
  await expect(title(page, '編集')).toBeVisible();
  await still(page);
  const editing = page.url();
  await page.getByLabel('製品の名前').evaluate((input) => {
    input.style.marginLeft = '-20px';
  });
  const [, y] = await middle(page.getByLabel('メーカー', { exact: true }));
  await finger.pull([24, y], [250, 0]);
  await finger.send('touchEnd');
  expect(page.url()).toBe(editing);
  await finger.pull([6, 300], [250, 0]);
  await finger.drop(page);
  await expect.poll(() => page.url()).toBe(opened);
  await still(page);
  expect(errors).toEqual([]);
});

test('登録はシートで開き、どの閉じ方でも元の画面とボタンに戻る', async ({ page }) => {
  await signUp(page, 'e2e-291@example.com');
  const errors = watchErrors(page);
  await add2(page, '架空の炊飯器');
  await still(page);
  const risen = () =>
    expect
      .poll(() => page.locator('.sheet').evaluate((element) => element.getAnimations().length))
      .toBe(0);
  const open = async () => {
    await pressReady(page, '登録');
    await expect(choice(page)).toBeFocused();
    await risen();
  };
  /** シートの上の、裏の見えている所。シートの高さは、端末の文字で変わる */
  const above = async () => {
    const top = (await page.locator('.sheet').boundingBox())?.y ?? 0;
    expect(top).toBeGreaterThan(20);
    return top / 2;
  };
  const closed = async () => {
    await expect(sheet(page)).toHaveCount(0);
    await still(page);
    expect(new URL(page.url()).pathname).toBe('/list');
    await expect(button(page, '登録')).toBeFocused();
    await expect(row(page, '架空の炊飯器')).toBeVisible();
  };
  await freeze(page);
  await pressReady(page, '登録');
  await expect(sheet(page)).toBeVisible();
  await shoot(page, '05-sheet-half-390');
  await resume(page);
  await expect(choice(page)).toBeFocused();
  await risen();
  await shoot(page, '06-sheet-390');
  await button(page, 'やめる').click();
  await closed();
  await open();
  await page.keyboard.press('Escape');
  await closed();
  await open();
  await page.mouse.click(200, await above());
  await closed();
  await open();
  await page.goBack();
  await closed();
  // 続けて 2 度押しても、もう 1 つ前までは戻らず、裏の行も開かない
  await open();
  await page.mouse.dblclick(200, await above());
  await closed();

  const finger = await Finger.on(page);
  await open();
  const [x, y] = await middle(page.locator('.sheet-grip'));
  await finger.pull([x, y], [0, 60]);
  await finger.drop(page);
  await expect(sheet(page)).toBeVisible();
  await risen();
  expect((await middle(page.locator('.sheet-grip')))[1]).toBe(y);
  await finger.pull([x, y], [0, 320]);
  await shoot(page, '07-sheet-pulled-390');
  await finger.drop(page);
  await closed();

  // 種類を選ぶと、いつもの画面へ進む。「戻る」で選び直せる
  await open();
  await freeze(page);
  await page.getByRole('button', { name: /^製品/ }).click();
  await expect(title(page, '製品を登録')).toBeFocused();
  await expect(home(page)).toHaveAttribute('data-motion', 'forward');
  await shoot(page, '08-sheet-to-form-390');
  await resume(page);
  await still(page);
  await button(page, '戻る').click();
  await expect(choice(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await closed();
  await startNew(page);
  await fill(page, { 製品の名前: '架空の掃除機' });
  await pressReady(page, '保存する');
  await expect(title(page, '架空の掃除機')).toBeVisible();
  await button(page, '戻る').click();
  await expect(row(page, '架空の掃除機')).toBeVisible();
  await still(page);
  expect(errors).toEqual([]);
});

test('開くボタンを 2 度押しても、シートは開いたまま', async ({ page }) => {
  await signUp(page, 'e2e-297@example.com');
  await add2(page, '架空の炊飯器');
  await still(page);
  // 2 つ目の押した所に、シートの裏が来たことにする
  await button(page, '登録').evaluate(async (opener: HTMLElement) => {
    opener.click();
    const shade = () => document.querySelector<HTMLElement>('.sheet-shade');
    while (!shade()) await Promise.resolve();
    shade()?.click();
  });
  await expect(choice(page)).toBeFocused();
  await still(page);
  await expect(sheet(page)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/products/new');
});

test('金額を隠したら、前に開いた画面の写しにも残さない', async ({ page }) => {
  await signUp(page, 'e2e-298@example.com');
  await tab(page, '一覧').click();
  await startNew(page, '契約');
  await fill(page, { 名前: '架空の配信', 金額: '73451' });
  await pressReady(page, '保存する');
  await expect(title(page, '架空の配信')).toBeVisible();
  await tab(page, 'お金').click();
  await row(page, '架空の配信').first().click();
  await expect(title(page, '架空の配信')).toBeVisible();
  await still(page);
  const finger = await Finger.on(page);
  // 隠す前は、後ろに写しが見える
  await finger.pull([8, 500], [110, 0]);
  await expect(page.locator('.motion-layer')).toContainText('73,451');
  await finger.send('touchCancel');
  await still(page);

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: '金額を隠す' }).click();
  await page.goBack();
  await expect(title(page, '架空の配信')).toBeVisible();
  await still(page);
  await finger.pull([8, 500], [110, 0]);
  await expect(page.locator('.motion-layer')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toMatch(/73,?451/);
  await finger.send('touchCancel');
  await still(page);
});

const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);

test('メンテの行を右へ払うと、ボタンと同じ枠が開き、勝手には記録しない', async ({ page }) => {
  await signUp(page, 'e2e-292@example.com');
  const errors = watchErrors(page);
  await tab(page, '一覧').click();
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: 'あおぞら号' });
  await pressReady(page, '保存する');
  await expect(title(page, 'あおぞら号')).toBeVisible();
  await tab(page, 'やることを足す').click();
  await page.getByRole('radio', { name: '洗車', exact: true }).check();
  await fill(page, { 前にやった日: await dayBefore(page, 40) });
  await pressReady(page, '保存する');
  await expect(button(page, '洗車をやった')).toBeVisible();
  await sent(page);
  await still(page);
  await button(page, '洗車をやった').scrollIntoViewIfNeeded();
  const finger = await Finger.on(page);
  const name = page.locator('.care-tasks .item-text strong');
  const panel = button(page, '記録する');
  const from = async (): Promise<Point> => [60, (await middle(name))[1]];

  // しきい値の手前、縦、取り上げられたとき
  await finger.pull(await from(), [80, 0]);
  await expect(page.locator('.swipe-under')).toBeVisible();
  await finger.send('touchEnd');
  await expect(page.locator('.swipe-under')).toHaveCount(0);
  await finger.pull(await from(), [20, -120]);
  await finger.send('touchEnd');
  await finger.pull(await from(), [150, 0]);
  await finger.send('touchCancel');
  await expect(page.locator('.swipe-under')).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  await expect(page.getByText('やった記録 1 件を見る')).toBeVisible();

  await finger.pull(await from(), [150, 0]);
  await shoot(page, '09-care-swipe-390');
  await finger.send('touchEnd');
  await expect(panel).toBeVisible();
  // まだ記録していないので、済んだ印は出さない
  await expect(page.locator('.cheer')).toHaveCount(0);
  await expect(page.getByText('やった記録 1 件を見る')).toBeVisible();
  await still(page);
  await pressReady(page, '記録する');
  await expect(page.getByText(/をやったことを記録しました。/)).toBeFocused();
  await expect(page.getByText('やった記録 2 件を見る')).toBeVisible();
  await shoot(page, '10-care-done-390');
  expect(errors).toEqual([]);
});

const today = (page: Page) => page.getByRole('region', { name: 'きょうのリマインダー' });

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

test('きょうのリマインダーは、払った 1 つだけが済みになる', async ({ page }) => {
  await signUp(page, 'e2e-293@example.com');
  const errors = watchErrors(page);
  await page.evaluate(() => {
    Object.assign(window, { buzzes: 0 });
    navigator.vibrate = () => {
      (window as unknown as { buzzes: number }).buzzes += 1;
      return true;
    };
  });
  await addDaily(page, '植木に水をやる');
  await addDaily(page, '花だんを見る');
  await tab(page, '期限').click();
  await expect(today(page).getByRole('listitem')).toHaveCount(2);
  await still(page);
  const finger = await Finger.on(page);
  const start = async (): Promise<Point> => {
    const [, y] = await middle(today(page).getByRole('listitem').first());
    return [110, y];
  };
  await finger.pull(await start(), [80, 0]);
  await finger.send('touchEnd');
  await expect(page.locator('.swipe-under')).toHaveCount(0);
  await expect(today(page).getByRole('listitem')).toHaveCount(2);

  await finger.pull(await start(), [150, 0]);
  await expect(page.locator('.swipe-under')).toBeVisible();
  await shoot(page, '11-reminder-swipe-390');
  await freeze(page);
  await finger.send('touchEnd');
  // 印を見せている間も、もう押せず、送る。ほかの行は動かない
  await expect(today(page).getByRole('listitem').first()).toHaveAttribute('inert', '');
  await expect(page.locator('.cheer')).toHaveCount(1);
  await shoot(page, '12-reminder-done-390');
  await resume(page);
  await still(page);
  await expect(today(page).getByRole('listitem')).toHaveCount(1);
  await expect(today(page)).toContainText('花だんを見る');
  expect(await page.evaluate(() => (window as unknown as { buzzes: number }).buzzes)).toBe(1);

  await page.waitForFunction(
    (from) => performance.now() - from > 1000,
    await page.evaluate(() => performance.now()),
  );
  await button(page, '「花だんを見る」をやった').click();
  await expect(today(page)).toHaveCount(0);
  await still(page);
  expect(errors).toEqual([]);
});

test('動きを減らす設定でも、広い画面でも、動かさずに同じことができる', async ({ page }) => {
  await signUp(page, 'e2e-294@example.com');
  await add2(page, '架空の炊飯器');
  await still(page);
  const count = () => page.evaluate(() => (window as unknown as { started?: number }).started ?? 0);
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- 後で `apply` で呼ぶ
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...input) {
      const target = window as unknown as { started?: number };
      target.started = (target.started ?? 0) + 1;
      return animate.apply(this, input);
    };
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await row(page, '架空の炊飯器').click();
  await expect(title(page, '架空の炊飯器')).toBeVisible();
  const finger = await Finger.on(page);
  await finger.pull([8, 500], [250, 0]);
  expect((await shifts(page)).live).toBe(0);
  await finger.send('touchEnd');
  await expect(title(page, '一覧')).toBeVisible();
  await pressReady(page, '登録');
  await expect(sheet(page)).toBeVisible();
  const [x, y] = await middle(page.locator('.sheet-grip'));
  await finger.pull([x, y], [0, 320]);
  await finger.send('touchEnd');
  await expect(sheet(page)).toHaveCount(0);
  await expect(button(page, '登録')).toBeFocused();
  expect(await count()).toBe(0);

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1200, height: 844 });
  await row(page, '架空の炊飯器').click();
  await expect(title(page, '架空の炊飯器')).toBeVisible();
  await expect(page.locator('.list-pane')).toBeVisible();
  await shoot(page, '13-wide-1200');
  await finger.pull([8, 500], [300, 0]);
  await finger.send('touchEnd');
  await expect(title(page, '架空の炊飯器')).toBeVisible();
  await pressReady(page, '登録');
  await expect(choice(page)).toBeFocused();
  await expect(sheet(page)).toHaveCount(0);
  await shoot(page, '14-wide-kinds-1200');
  await button(page, '戻る').click();
  await expect(title(page, '架空の炊飯器')).toBeVisible();
  expect(await count()).toBe(0);
});

test('写真を付けた記録は、行の写真から動く', async ({ page }) => {
  await signUp(page, 'e2e-295@example.com');
  const errors = watchErrors(page);
  await add(page, { 製品の名前: '架空の炊飯器' });
  await page.getByRole('link', { name: /製品の写真を付ける/ }).click();
  const areas = [
    { color: '#7ab8a0', box: [0, 0, 600, 400] as [number, number, number, number] },
    { color: '#c05030', box: [200, 100, 200, 200] as [number, number, number, number] },
  ];
  await pick(page, await draw(page, { width: 600, height: 400, areas }));
  await expect(page.getByRole('img', { name: '製品の写真' })).toBeVisible();
  await pressReady(page, 'この写真を使う');
  await expect(button(page, '編集')).toBeVisible();
  await sent(page);
  await still(page);
  const drawn = () =>
    page
      .locator('.motion-fly img, .motion-view img')
      .evaluateAll((images) => images.map((image) => (image as HTMLImageElement).naturalWidth > 0));
  await tab(page, '一覧').click();
  await expect(page.locator('.items img')).toBeVisible();
  await freeze(page);
  await row(page, '架空の炊飯器').click();
  await expect(page.locator('.motion-fly')).toHaveCount(1);
  // 写しは、元の画像を放した後も出ている
  expect(await drawn()).toEqual([true, true]);
  await shoot(page, '15-photo-open-half-390');
  await resume(page);
  await still(page);
  await expect(page.locator('.large-photo')).toBeVisible();
  await freeze(page);
  await button(page, '戻る').click();
  await expect(page.locator('.motion-fly')).toHaveCount(1);
  expect(await drawn()).toEqual([true, true]);
  await shoot(page, '16-photo-back-half-390');
  await resume(page);
  await still(page);
  expect(errors).toEqual([]);
});

test.describe('iPhone', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });

  test('OS の「戻る」には動きを重ねず、左の端の払いも OS に任せる', async ({ page }) => {
    await signUp(page, 'e2e-296@example.com');
    await add2(page, '架空の炊飯器');
    await still(page);
    await row(page, '架空の炊飯器').click();
    await expect(title(page, '架空の炊飯器')).toBeVisible();
    await still(page);
    const opened = page.url();
    const finger = await Finger.on(page);
    await freeze(page);
    await finger.pull([8, 500], [300, 0]);
    await finger.send('touchEnd');
    expect(page.url()).toBe(opened);
    await expect(layer(page)).toHaveCount(0);
    // OS の払いは、`popstate` だけが届く
    await page.evaluate(() => {
      history.back();
    });
    await expect(title(page, '一覧')).toBeVisible();
    await expect(layer(page)).toHaveCount(0);
    await row(page, '架空の炊飯器').click();
    await expect(home(page)).toHaveAttribute('data-motion', 'forward');
    // 進んでいる途中に OS で戻っても、残らない
    await page.evaluate(() => {
      history.back();
    });
    await expect(title(page, '一覧')).toBeVisible();
    await still(page);
    await resume(page);
    await row(page, '架空の炊飯器').click();
    await still(page);
    await freeze(page);
    await button(page, '戻る').click();
    await expect(home(page)).toHaveAttribute('data-motion', 'back');
    await resume(page);
    await still(page);
  });
});
