// 期限の通知の、端末の側。通知のサービスは偽物で、サーバーは本物。中身は架空のもの
import { devices, expect, type Page, test } from '@playwright/test';
import { fits, heading, press, signOut, signUp } from './support/identity.ts';
import {
  button,
  fill,
  openDetails,
  pressReady,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';
import { fakePush, hasTarget, pushWorker, reminderOf } from './support/push.ts';

const OFFER = '知らせを受け取りますか';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(120_000);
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

/** どの幅でもはみ出さないことを確かめ、REMINDER_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.connection, .rows li, .switch-row, .note, .aside'))
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(({ className }) => className),
    );
    expect(cut, `${name} ${String(width)}`).toEqual([]);
    const directory = process.env.REMINDER_SHOTS;
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
}

const section = (page: Page) => page.getByRole('region', { name: 'お知らせ', exact: true });
const main = (page: Page) => section(page).getByRole('switch', { name: 'この端末に知らせる' });

/** 60 日後に期限のある家を登録する */
async function addDeadline(page: Page, name: string): Promise<void> {
  const dueOn = await page.evaluate(() =>
    new Date(Date.now() + 60 * 864e5).toLocaleDateString('sv-SE'),
  );
  await tab(page, '期限').click();
  await startNew(page, '家');
  await openDetails(page);
  await fill(page, { 名前: name, 次の点検の日: dueOn });
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await sent(page);
}

test('はじめて期限を入れたら 1 度だけ聞き、受け取ると、宛先と知らせる日がサーバーに入る', async ({
  page,
}) => {
  await fakePush(page);
  await signUp(page, 'e2e-221@example.com');
  const errors = watchErrors(page);
  await expect(page.getByText(OFFER)).toHaveCount(0);
  await addDeadline(page, '架空の給湯器');
  await expect(page.getByText(OFFER)).toBeVisible();
  await look(page, '01-offer');
  expect((await reminderOf(page)).subscription).toBeNull();

  await button(page, '受け取る').click();
  await expect(page.getByText(OFFER)).toHaveCount(0);
  await expect.poll(async () => (await reminderOf(page)).vaults[0]?.current).toBeTruthy();
  expect(await reminderOf(page)).toMatchObject({
    subscription: { mutedVaultIds: [] },
    vaults: [{ wanted: true }],
  });

  await pressReady(page, '点検のお知らせ');
  await expect(page.getByText('期限の近いものがあることだけを、朝に知らせます。')).toBeVisible();
  await look(page, '02-notice');

  await tab(page, '設定').click();
  await expect(main(page)).toHaveAttribute('aria-checked', 'true');
  await look(page, '03-settings-on');
  // 読み直しても、宛先を書き直さない
  let writes = 0;
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().includes('/api/reminder')) writes += 1;
  });
  const asked = page.waitForResponse('**/api/reminder');
  await page.reload();
  await asked;
  await expect(main(page)).toHaveAttribute('aria-disabled', 'false');
  await expect(main(page)).toHaveAttribute('aria-checked', 'true');
  expect(writes).toBe(0);

  await main(page).click();
  await expect(main(page)).toHaveAttribute('aria-checked', 'false');
  await look(page, '04-settings-off');
  expect((await reminderOf(page)).subscription).toBeNull();
  expect(await hasTarget(page)).toBe(false);
  expect(errors).toEqual([]);
});

test('断ったら、もう聞かない。届かない端末では、設定への道を出す', async ({ page }) => {
  await fakePush(page);
  await signUp(page, 'e2e-222@example.com');
  await addDeadline(page, '架空の浄化槽');
  await button(page, 'いらない').click();
  await expect(page.getByText(OFFER)).toHaveCount(0);
  await page.reload();
  await expect(title(page, '架空の浄化槽')).toBeVisible();
  await pressReady(page, '点検のお知らせ');
  await expect(page.getByText('この端末には、まだ届きません。')).toBeVisible();
  await expect(page.getByText(OFFER)).toHaveCount(0);
  await look(page, '05-notice-off');
  await page.getByRole('link', { name: '設定を開く' }).click();
  await expect(main(page)).toHaveAttribute('aria-checked', 'false');
});

test('保管庫ごとに切れる。ログアウトすると、宛先が端末からもサーバーからも消える', async ({
  page,
}) => {
  await fakePush(page);
  const { recoveryKey } = await signUp(page, 'e2e-223@example.com');
  await tab(page, '設定').click();
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await page.getByLabel('保管庫の名前').fill('みどり家');
  await page.getByLabel('あなたの名前').fill('あおい');
  await button(page, '作る').click();
  await expect(heading(page, '先に、鍵を開いてください')).toBeVisible();
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await button(page, '開く').click();
  await expect(title(page, 'みどり家の保管庫')).toBeVisible();

  await tab(page, '設定').click();
  await main(page).click();
  const shared = section(page).getByRole('switch', { name: 'みどり家' });
  await expect(shared).toHaveAttribute('aria-checked', 'true');
  await shared.click();
  await expect(shared).toHaveAttribute('aria-checked', 'false');
  await expect
    .poll(async () => (await reminderOf(page)).vaults.map(({ wanted }) => wanted).sort())
    .toEqual([false, true]);
  await look(page, '06-vaults');

  const row = () =>
    page.request.post('/cdn-cgi/explorer/api/d1/database/DB/raw', {
      data: {
        sql: 'SELECT count(*) AS count FROM push_subscriptions WHERE muted LIKE ?',
        params: [`%${muted}%`],
      },
    });
  const [muted = ''] = (await reminderOf(page)).subscription?.mutedVaultIds ?? [];
  const count = async () => {
    const { result } = (await (await row()).json()) as {
      result: { results: { rows: number[][] } }[];
    };
    return result[0]?.results.rows[0]?.[0];
  };
  expect(await count()).toBe(1);
  await signOut(page);
  await expect.poll(() => hasTarget(page)).toBe(false);
  await expect.poll(count).toBe(0);
});

test('機能が切なら、設定に出さず、知らせる日のところで、届けられないと書く', async ({ page }) => {
  await fakePush(page);
  await page.route('**/api/reminder', (route) =>
    route.fulfill({
      json: { enabled: false, publicKey: null, subscription: null, vaults: [] },
    }),
  );
  await signUp(page, 'e2e-224@example.com');
  await addDeadline(page, '架空の換気扇');
  await expect(page.getByText(OFFER)).toHaveCount(0);
  await pressReady(page, '点検のお知らせ');
  await expect(page.getByText('いまは、お知らせを届けられません。')).toBeVisible();
  await look(page, '07-notice-unavailable');
  await tab(page, '設定').click();
  await expect(button(page, 'ログアウト')).toBeVisible();
  await expect(section(page)).toHaveCount(0);
});

test('本物の Service Worker が、中身のない通知でも 1 つだけ出す', async ({ context, page }) => {
  const started = context.waitForEvent('serviceworker');
  const cdp = await context.newCDPSession(page);
  const registered = new Promise<string>((resolve) => {
    cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      const active = versions.find(({ status }) => status === 'activated');
      if (active) resolve(active.registrationId);
    });
  });
  await cdp.send('ServiceWorker.enable');
  await page.goto('/');
  const registrationId = await registered;
  const worker = await started;
  // 画面のない Chromium は通知を許さないので、出そうとしたことを数える
  await worker.evaluate(() => {
    const shown: unknown[] = [];
    Object.assign(self, { shown });
    Object.assign(ServiceWorkerRegistration.prototype, {
      showNotification: (title: string, { tag }: NotificationOptions) => {
        shown.push([title, tag]);
        return Promise.resolve();
      },
    });
  });
  const shown = () => worker.evaluate(() => (self as unknown as { shown: unknown[] }).shown);
  const { origin } = new URL(page.url());
  const one = ['お知らせがあります', 'reminder'];
  await cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId, data: '' });
  await expect.poll(shown).toEqual([one]);
  const data = '{"title":"架空の名前"}';
  await cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId, data });
  await expect.poll(shown).toEqual([one, one]);
});

test('通知を押して戻ると期限の画面に移り、入力の途中なら、そのままにする', async ({ page }) => {
  await signUp(page, 'e2e-225@example.com');
  await page.evaluate(() => navigator.serviceWorker.ready);
  const pressed = () =>
    page.evaluate(() => {
      navigator.serviceWorker.dispatchEvent(
        new MessageEvent('message', { data: 'open-deadlines' }),
      );
    });
  await tab(page, '設定').click();
  await expect(title(page, '設定')).toBeVisible();
  await pressed();
  await expect(page).toHaveURL('/');
  await startNew(page);
  await fill(page, { 製品の名前: '打ちかけ' });
  await pressed();
  await expect(page.getByLabel('製品の名前', { exact: true })).toHaveValue('打ちかけ');
});

test.describe('iPhone のブラウザ', () => {
  const { userAgent, hasTouch, isMobile } = devices['iPhone 15'];
  test.use({ userAgent, hasTouch, isMobile });

  test('スイッチの代わりに、ホーム画面に追加する手順を出す', async ({ page }) => {
    await signUp(page, 'e2e-226@example.com');
    await tab(page, '設定').click();
    await expect(section(page)).toContainText('ホーム画面に追加すると、知らせを受け取れます');
    await expect(section(page).getByRole('switch')).toHaveCount(0);
    // 手順は 1 つだけ
    await expect(button(page, 'ホーム画面に追加')).toHaveCount(1);
    await button(page, 'ホーム画面に追加').click();
    await expect(section(page).getByRole('listitem')).toHaveCount(3);
    await look(page, '08-iphone');
  });

  test('ホーム画面のアプリでは、iPhone の案内を先に出す', async ({ page }) => {
    await fakePush(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { get: () => true });
    });
    await signUp(page, 'e2e-230@example.com');
    await tab(page, '設定').click();
    await section(page).getByRole('switch', { name: 'このスマホに知らせる' }).click();
    await section(page).getByText('音やポップアップが出ないとき').click();
    await expect(section(page).getByRole('heading', { level: 3 })).toHaveText([
      'iPhone',
      'Android',
    ]);
    await look(page, '12-trial-iphone');
  });
});

test('通知を断っていたら、端末の設定で直すことを伝える', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Notification, 'permission', { get: () => 'denied' });
  });
  await signUp(page, 'e2e-227@example.com');
  await tab(page, '設定').click();
  await expect(section(page)).toContainText('通知が止められています');
  await expect(section(page).getByRole('switch')).toHaveCount(0);
  await look(page, '09-denied');
});

test('受け取っている端末でだけ、試しの通知を頼める。続けて押しても 1 つだけ出る', async ({
  context,
  page,
}) => {
  await fakePush(page);
  await signUp(page, 'e2e-228@example.com');
  await page.evaluate(() => navigator.serviceWorker.ready);
  const { worker, shown } = await pushWorker(context, page);
  // 5 秒の待ちは、手で放すまで止める
  await worker.evaluate(() => {
    const original = self.setTimeout.bind(self);
    const held: (() => void)[] = [];
    Object.assign(self, {
      held,
      setTimeout: (run: () => void, wait: number) =>
        wait === 5_000 ? held.push(run) : original(run, wait),
    });
  });
  await tab(page, '設定').click();
  await expect(main(page)).toHaveAttribute('aria-disabled', 'false');
  const trial = section(page).getByRole('button', { name: '試しに知らせる' });
  await expect(trial).toHaveCount(0);
  await main(page).click();
  await trial.click();
  const accepted = section(page).getByText('5 秒ほど後に知らせます。');
  await expect(accepted).toBeVisible();
  await trial.click();
  await expect(accepted).toBeVisible();
  expect(await shown()).toEqual([]);
  const release = () =>
    worker.evaluate(() => {
      const { held } = self as unknown as { held: (() => void)[] };
      for (const run of held) run();
      return held.length;
    });
  expect(await release()).toBe(1);
  await expect
    .poll(shown)
    .toEqual([['お知らせの試しです', '音が鳴って、この通知が見えれば大丈夫です。']]);

  await section(page).getByText('音やポップアップが出ないとき').click();
  await expect(section(page).getByRole('heading', { level: 3 })).toHaveText(['Android', 'iPhone']);
  await look(page, '10-trial');

  await main(page).click();
  await expect(main(page)).toHaveAttribute('aria-checked', 'false');
  await expect(trial).toHaveCount(0);
});

test('前の版の Service Worker が答えなければ、開き直すように伝える', async ({ page }) => {
  await fakePush(page);
  await signUp(page, 'e2e-229@example.com');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await tab(page, '設定').click();
  await main(page).click();
  // 前の版は、知らない頼みに答えない。答えを待つ 3 秒は、待たずに進める
  await page.evaluate(() => {
    const post = Reflect.get(ServiceWorker.prototype, 'postMessage') as (
      ...sent: unknown[]
    ) => void;
    Object.assign(ServiceWorker.prototype, {
      postMessage(this: ServiceWorker, message: unknown, ...rest: unknown[]) {
        if (message !== 'try-notice') post.call(this, message, ...rest);
      },
    });
    const original = window.setTimeout.bind(window);
    Object.assign(window, {
      setTimeout: (run: (...given: unknown[]) => void, wait?: number, ...given: unknown[]) =>
        original(run, wait === 3_000 ? 0 : wait, ...given),
    });
  });
  await section(page).getByRole('button', { name: '試しに知らせる' }).click();
  await expect(section(page)).toContainText('アプリを開き直してください。');
  await look(page, '11-trial-old');
});
