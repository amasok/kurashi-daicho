// 設定の「保管庫」: 作る、招く、参加を申し込む、認める。名前は架空のもの
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  enterByEmail,
  fits,
  heading,
  noteRecoveryKey,
  openSecurity,
  press,
  register,
  signUp,
} from './support/identity.ts';
import { add } from './support/library.ts';

const HOME = 'みどり家';
const TITLE = `${HOME}の保管庫`;
const API = '**/api/shared**';

/** 主な画面の写真を撮る。HOUSEHOLD_SHOTS に置き場所を渡したときだけ */
async function shoot(page: Page, name: string) {
  const directory = process.env.HOUSEHOLD_SHOTS;
  if (!directory) return;
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await fits(page);
  await page.screenshot({ path: `${directory}/${name}.png`, fullPage: true });
  if (size) await page.setViewportSize(size);
}

const openSettings = (page: Page) => page.getByRole('link', { name: '設定' }).click();

/** 設定の「保管庫」から、1 つの保管庫の画面へ */
async function openVault(page: Page) {
  await openSettings(page);
  await page.getByRole('link', { name: new RegExp(`^${HOME}`) }).click();
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
}

async function openKeys(page: Page, recoveryKey: string) {
  await expect(heading(page, '先に、鍵を開いてください')).toBeVisible();
  await fits(page);
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
}

async function create(page: Page, recoveryKey: string, memberName = 'あおい') {
  await openSettings(page);
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await page.getByLabel('保管庫の名前').fill(HOME);
  await page.getByLabel('あなたの名前').fill(memberName);
  await page.getByRole('button', { name: '作る', exact: true }).click();
  await openKeys(page, recoveryKey);
}

/** @returns 招待のリンク。閉じる前の画面にいる */
async function invite(page: Page, recoveryKey: string): Promise<string> {
  await press(page, '人を招く');
  await press(page, 'リンクを作る');
  await openKeys(page, recoveryKey);
  return page.getByLabel('招待のリンク', { exact: true }).inputValue();
}

async function phone(browser: Browser): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
  return { context, page: await context.newPage() };
}

/** 端末の DB・保存・履歴・キャッシュに残したもの */
const kept = async (page: Page, context: BrowserContext) =>
  JSON.stringify([
    await context.storageState({ indexedDB: true }),
    await page.evaluate(async () => {
      const cached: string[] = [];
      for (const name of await caches.keys()) {
        for (const { url } of await (await caches.open(name)).keys()) cached.push(url);
      }
      const { sessionStorage, history, location } = window;
      return [JSON.stringify(sessionStorage), JSON.stringify(history.state), location.href, cached];
    }),
  ]);

test('作って招き、参加を認めると、2 人とも保管庫が見える。秘密はどこにも残さない', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const aoi = await phone(browser);
  const sora = await phone(browser);
  const sent: string[] = [];
  for (const { page } of [aoi, sora]) {
    page.on('request', (request) => sent.push(request.url(), request.postData() ?? ''));
  }
  const { recoveryKey } = await signUp(aoi.page, 'e2e-141@example.com');
  await openSettings(aoi.page);
  await expect(aoi.page.getByRole('link', { name: '自分 あなただけ' })).toBeVisible();
  await fits(aoi.page);
  await shoot(aoi.page, '1-none');
  await aoi.page.getByRole('link', { name: '作る', exact: true }).click();
  const make = aoi.page.getByRole('button', { name: '作る', exact: true });
  await make.click();
  await expect(aoi.page.getByText('保管庫の名前を入れてください')).toBeVisible();
  await fits(aoi.page);
  await shoot(aoi.page, '2-create');
  await aoi.page.getByLabel('保管庫の名前').fill(HOME);
  await aoi.page.getByLabel('あなたの名前').fill('あおい');
  // キーボードだけでも送れる
  await aoi.page.keyboard.press('Enter');
  await expect(heading(aoi.page, '先に、鍵を開いてください')).toBeVisible();
  // 戻っても、入れたものが残る
  await press(aoi.page, '戻る');
  await expect(aoi.page.getByLabel('保管庫の名前')).toHaveValue(HOME);
  await make.click();
  await openKeys(aoi.page, recoveryKey);
  await expect(aoi.page.getByText('保管庫を作りました')).toBeVisible();
  await expect(aoi.page.getByRole('heading', { name: TITLE })).toBeVisible();
  await expect(aoi.page.getByRole('listitem').filter({ hasText: 'あおい' })).toContainText(
    'あおい（あなた）オーナー',
  );
  await fits(aoi.page);

  await press(aoi.page, '人を招く');
  // 選ばなければ、見るだけ
  await expect(aoi.page.getByRole('radio', { name: '見るだけ' })).toBeChecked();
  await aoi.page.getByRole('radio', { name: '編集できる' }).check();
  // 運営者には、「使える人」への道を出す。運営者でない人の文は allowed_people.spec.ts で確かめる
  await expect(aoi.page.getByRole('link', { name: '「使える人」を開く' })).toBeVisible();
  await fits(aoi.page);
  await shoot(aoi.page, '3-invite');
  await press(aoi.page, 'リンクを作る');
  await openKeys(aoi.page, recoveryKey);
  await expect(heading(aoi.page, 'リンクを渡してください')).toBeVisible();
  await expect(aoi.page.getByRole('img', { name: /QR コード/ })).toBeVisible();
  await fits(aoi.page);
  await shoot(aoi.page, '4-link');
  const link = await aoi.page.getByLabel('招待のリンク', { exact: true }).inputValue();
  expect(link).toMatch(/^http:\/\/localhost:8790\/join#[A-Za-z0-9_-]{43}$/);
  const secret = link.slice(-43);
  await press(aoi.page, '渡しました');
  await expect(aoi.page.getByText('まだ使われていません')).toBeVisible();
  await fits(aoi.page);
  expect(await aoi.page.content()).not.toContain(secret);

  // 招かれた人は、リンクから登録する
  await sora.page.goto(link);
  await expect(sora.page.getByText('招待のリンクを開きました')).toBeVisible();
  expect(sora.page.url()).not.toContain(secret);
  await fits(sora.page);
  await enterByEmail(sora.page, 'e2e-142@example.com');
  const soraKey = await noteRecoveryKey(sora.page);
  await press(sora.page, '登録する');
  await press(sora.page, 'あとで作る');
  await expect(heading(sora.page, '保管庫に参加する')).toBeVisible();
  await expect(sora.page.getByText(HOME)).toBeVisible();
  await expect(sora.page.getByText('あおい')).toBeVisible();
  await sora.page.getByLabel('あなたの名前').fill('そら');
  await fits(sora.page);
  await shoot(sora.page, '5-join');
  await press(sora.page, '参加を申し込む');
  await openKeys(sora.page, soraKey);
  await expect(sora.page.getByText('参加を申し込みました')).toBeVisible();
  await fits(sora.page);
  await shoot(sora.page, '6-waiting');

  // オーナーは、開き直すと一覧に案内が出る
  await aoi.page.goto('/');
  await expect(aoi.page.getByText(`${TITLE}に、参加の申し込みがあります`)).toBeVisible();
  await fits(aoi.page);
  await aoi.page.getByRole('link', { name: '見る', exact: true }).click();
  await expect(aoi.page.getByRole('button', { name: '申し込みを見る' })).toBeVisible();
  await shoot(aoi.page, '7-requested');
  await press(aoi.page, '申し込みを見る');
  await openKeys(aoi.page, recoveryKey);
  await expect(aoi.page.getByText('そらさん本人が申し込んだか')).toBeVisible();
  await fits(aoi.page);
  await shoot(aoi.page, '8-approve');
  await press(aoi.page, '参加を認める');
  await expect(aoi.page.getByText('参加を認めました')).toBeVisible();
  await expect(aoi.page.getByText('そらさんが参加しました')).toBeVisible();
  await fits(aoi.page);
  await shoot(aoi.page, '9-members');

  // 認められた人は、聞かれずに見える
  await sora.page.goto('/');
  await openVault(sora.page);
  await expect(sora.page.getByRole('listitem').filter({ hasText: 'そら' }).first()).toContainText(
    'そら（あなた）編集できる',
  );
  await expect(sora.page.getByRole('button', { name: '人を招く' })).toHaveCount(0);
  await fits(sora.page);
  // 共有の保管庫に入っても、製品は自分だけの保管庫に入る
  await sora.page.getByRole('link', { name: '一覧' }).click();
  await add(sora.page, { 製品の名前: '架空のケトル' });

  for (const { page, context } of [aoi, sora]) {
    expect(await kept(page, context)).not.toContain(secret);
    await context.close();
  }
  const all = sent.join('\n');
  expect(all).not.toContain(secret);
  for (const name of [HOME, 'あおい', 'そら']) expect(all).not.toContain(name);
});

test('端末には、自分だけの保管庫を今までの場所に置き、共有の鍵は別の項目に置く', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-143@example.com');
  await create(page, recoveryKey);
  await expect(page.getByText('保管庫を作りました')).toBeVisible();
  // 1 つ前の画面は、この行の format 1 と `vaults` だけを読む
  const row = await page.evaluate(async () => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(new Error('IndexedDB'));
        };
      });
    const database = await done(indexedDB.open('torisetsu'));
    const store = database.transaction('devices').objectStore('devices');
    const found = (await done(store.get('current'))) as {
      format: number;
      device: {
        vaults: { id: string }[];
        households: {
          id: string;
          vault: { id: string; key: CryptoKey };
          exchange: { privateKey: CryptoKey };
        }[];
      };
    };
    const { version } = database;
    database.close();
    const { vaults, households } = found.device;
    const [household] = households;
    if (!household) throw new Error('no household');
    return {
      version,
      format: found.format,
      vaults: vaults.length,
      households: households.length,
      isApart: vaults.every(({ id }) => id !== household.id),
      extractable: [household.vault.key.extractable, household.exchange.privateKey.extractable],
    };
  });
  expect(row).toEqual({
    version: 1,
    format: 1,
    vaults: 1,
    households: 1,
    isApart: true,
    extractable: [false, false],
  });
});

test('応答が届かなくても、同じ内容で送り直す。オフラインでは押せない', async ({
  page,
  context,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-144@example.com');
  const bodies: (string | null)[] = [];
  let lost = false;
  await page.route(API, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    bodies.push(route.request().postData());
    if (lost) return route.fallback();
    lost = true;
    await route.fetch();
    return route.abort();
  });
  await create(page, recoveryKey);
  await expect(heading(page, '保管庫を作れたか確かめられません')).toBeVisible();
  await press(page, 'もう一度確かめる');
  await expect(page.getByText('保管庫を作りました')).toBeVisible();
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toBe(bodies[0]);

  // 受け取り終えてから切る。切った後では、もう受け取れない
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('オフラインなので、保管庫のことは')).toBeVisible();
  // 前に見たものは、出し続ける
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
  await expect(page.getByRole('button', { name: '人を招く' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
});

test('招待を取り消すと、リンクは使えない。貼ったものが違えば、理由を出す', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const { recoveryKey } = await signUp(page, 'e2e-145@example.com');
  await create(page, recoveryKey);
  await expect(page.getByText('保管庫を作りました')).toBeVisible();
  const link = await invite(page, recoveryKey);
  await press(page, '渡しました');
  await press(page, 'までの招待を取り消す');
  await page.getByRole('button', { name: '取り消す', exact: true }).click();
  await expect(page.getByText('まだ使われていません')).toHaveCount(0);

  const other = await phone(browser);
  await other.page.goto('/');
  await enterByEmail(other.page, 'e2e-146@example.com');
  await noteRecoveryKey(other.page);
  await register(other.page);
  await openSettings(other.page);
  await other.page.getByRole('link', { name: '招待のリンクを貼る' }).click();
  await other.page.getByLabel('招待のリンク').fill('https://example.com/');
  await press(other.page, '招待を開く');
  await expect(other.page.getByText('招待のリンクではありません')).toBeVisible();
  await fits(other.page);
  await other.page.getByLabel('招待のリンク').fill(link);
  await press(other.page, '招待を開く');
  await expect(other.page.getByText('このリンクは使えません')).toBeVisible();
  await fits(other.page);
  await other.context.close();
});

test('ログインが切れた端末でリンクを開いても、ログインし直すと続きが出る。開き直せる', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const { recoveryKey } = await signUp(page, 'e2e-150@example.com');
  await create(page, recoveryKey);
  await expect(page.getByText('保管庫を作りました')).toBeVisible();
  const link = await invite(page, recoveryKey);

  const other = await phone(browser);
  const { code } = await signUp(other.page, 'e2e-151@example.com');
  await other.context.clearCookies();
  await other.page.goto(link);
  await expect(other.page.getByText('ログインが切れています').first()).toBeVisible();
  await expect(heading(other.page, '保管庫に参加する')).toBeVisible();
  await fits(other.page);
  await press(other.page, 'ログイン');
  await expect(other.page.getByText('招待のリンクを開きました')).toBeVisible();
  let failed = false;
  await other.page.route('**/api/shared/invites/open', (route) => {
    if (failed) return route.fallback();
    failed = true;
    return route.abort();
  });
  await enterByEmail(other.page, 'e2e-151@example.com', code);
  await expect(other.page.getByText('つながりませんでした')).toBeVisible();
  await fits(other.page);
  await press(other.page, 'もう一度開く');
  await expect(other.page.getByText(HOME)).toBeVisible();
  // 離れると、リンクを捨てる
  await press(other.page, '戻る');
  await other.page.getByRole('link', { name: '招待のリンクを貼る' }).click();
  await expect(other.page.getByLabel('招待のリンク')).toHaveValue('');
  await other.context.close();
});

test('機能が切で、共有の保管庫にも入っていなければ、入口を出さない。入っていれば出す', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-147@example.com');
  await create(page, recoveryKey);
  await expect(page.getByText('保管庫を作りました')).toBeVisible();
  await page.route(API, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as { households?: unknown };
    // 知らせの応答は、そのまま返す
    if (!body.households) return route.fulfill({ response });
    return route.fulfill({ response, json: { ...body, enabled: false } });
  });
  await page.goto('/settings');
  await expect(page.getByRole('link', { name: '作る', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: new RegExp(`^${HOME}`) }).click();
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
  await expect(page.getByRole('button', { name: '人を招く' })).toHaveCount(0);

  const other = await page.context().browser()?.newContext();
  if (!other) throw new Error('no browser');
  const fresh = await other.newPage();
  await fresh.route(API, async (route) =>
    route.fulfill({ json: { enabled: false, households: [] } }),
  );
  await signUp(fresh, 'e2e-148@example.com');
  const asked = fresh.waitForResponse(API);
  await fresh.goto('/settings');
  await asked;
  await expect(fresh.getByText('ログインと鍵')).toBeVisible();
  await expect(fresh.getByRole('heading', { name: '保管庫' })).toHaveCount(0);
  await openSecurity(fresh);
  await other.close();
});
