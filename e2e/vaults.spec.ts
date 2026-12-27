// 2 人が 2 つの共有の保管庫を使う。どの幅でも、はみ出しと画面のエラーがないこと。名前は架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import { fits, heading, press, signUp } from './support/identity.ts';
import { add } from './support/library.ts';

const [HOME, CAMP] = ['みどり家', 'キャンプ'];
const WIDTHS = [320, 390, 1200];

interface Person {
  readonly page: Page;
  readonly recoveryKey: string;
  /** 画面で起きたエラー */
  readonly errors: string[];
}

async function person(browser: Browser, email: string): Promise<Person> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  // ログインの前は、ログインしていないという答えが届く
  const account = await signUp(page, email);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return { page, errors, ...account };
}

/** どの幅でも横にはみ出さない。VAULT_SHOTS に置き場所を渡したときだけ、写真も撮る */
async function look(page: Page, name: string) {
  const directory = process.env.VAULT_SHOTS;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

async function openKeys({ page, recoveryKey }: Person) {
  await expect(heading(page, '先に、鍵を開いてください')).toBeVisible();
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
}

const openSettings = (page: Page) => page.getByRole('link', { name: '設定' }).click();
const row = (page: Page, name: string) => page.getByRole('link', { name: new RegExp(`^${name} `) });
const member = (page: Page, name: string) => page.getByRole('listitem').filter({ hasText: name });

async function openVault(page: Page, name: string) {
  await openSettings(page);
  await row(page, name).click();
  await expect(page.getByRole('heading', { name: `${name}の保管庫` })).toBeVisible();
}

async function create(owner: Person, name: string) {
  const { page } = owner;
  await openSettings(page);
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await page.getByLabel('保管庫の名前').fill(name);
  if (name === HOME) {
    await page.getByLabel('あなたの名前').fill('あおい');
    await look(page, '02-new');
  } else {
    // 前の保管庫で見せている名前が入っている
    await expect(page.getByLabel('あなたの名前')).toHaveValue('あおい');
  }
  await page.getByRole('button', { name: '作る', exact: true }).click();
  await openKeys(owner);
  await expect(page.getByRole('heading', { name: `${name}の保管庫` })).toBeVisible();
}

/** 招いて、申し込んで、認めるまで */
async function admit(owner: Person, guest: Person, name: string, role: string) {
  await openVault(owner.page, name);
  await press(owner.page, '人を招く');
  // 前に確かめた人がいると、その名前が選んである
  await owner.page.getByRole('radio', { name: '新しい人' }).check();
  await owner.page.getByRole('radio', { name: role }).check();
  if (name === HOME) await look(owner.page, '04-invite');
  await press(owner.page, 'リンクを作る');
  await openKeys(owner);
  const link = await owner.page.getByLabel('招待のリンク', { exact: true }).inputValue();
  if (name === HOME) await look(owner.page, '05-link');
  await press(owner.page, '渡しました');

  await guest.page.goto(link);
  await expect(guest.page.getByText('できること')).toBeVisible();
  await expect(guest.page.getByRole('definition').filter({ hasText: role })).toBeVisible();
  await guest.page.getByLabel('あなたの名前').fill('そら');
  if (name === HOME) await look(guest.page, '06-join');
  await press(guest.page, '参加を申し込む');
  await openKeys(guest);
  await expect(guest.page.getByText('参加を申し込みました')).toBeVisible();
  if (name === HOME) {
    await look(guest.page, '07-asked');
    await press(guest.page, '閉じる');
    await expect(guest.page.getByText('参加を申し込んでいます')).toBeVisible();
    await look(guest.page, '08-waiting');
  }

  await owner.page.goto('/');
  await expect(owner.page.getByText(`${name}の保管庫に、参加の申し込みがあります`)).toBeVisible();
  if (name === HOME) await look(owner.page, '09-bar');
  await owner.page.getByRole('link', { name: '見る', exact: true }).click();
  await expect(owner.page.getByRole('button', { name: '申し込みを見る' })).toBeVisible();
  if (name === HOME) await look(owner.page, '10-requested');
  await press(owner.page, '申し込みを見る');
  await openKeys(owner);
  await expect(owner.page.getByText('そらさん本人が申し込んだか')).toBeVisible();
  if (name === HOME) await look(owner.page, '11-review');
  await press(owner.page, '参加を認める');
  await expect(owner.page.getByText('参加を認めました')).toBeVisible();
  await expect(member(owner.page, 'そら').first()).toContainText(role);
}

test('2 つの保管庫に入った人の画面に、保管庫ごとの人とできることが出る', async ({ browser }) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-152@example.com');
  const sora = await person(browser, 'e2e-153@example.com');
  await openSettings(aoi.page);
  await look(aoi.page, '01-settings-first');
  await create(aoi, HOME);
  await look(aoi.page, '03-created');
  await create(aoi, CAMP);
  await admit(aoi, sora, HOME, '編集できる');
  await look(aoi.page, '12-approved');
  await admit(aoi, sora, CAMP, '見るだけ');

  // オーナーの一覧
  await openSettings(aoi.page);
  await expect(row(aoi.page, HOME)).toContainText('オーナー：あなた・ほか 1 人');
  await expect(row(aoi.page, CAMP)).toContainText('オーナー：あなた・ほか 1 人');
  await look(aoi.page, '13-settings-owner');

  // 入った人には、開き直すと、聞かれずに両方が出る
  await sora.page.goto('/settings');
  await expect(row(sora.page, '自分')).toContainText('あなただけ');
  await expect(row(sora.page, HOME)).toContainText('オーナー：あおい・編集できる');
  await expect(row(sora.page, CAMP)).toContainText('オーナー：あおい・見るだけ');
  await look(sora.page, '14-settings-member');
  await openVault(sora.page, CAMP);
  await expect(member(sora.page, 'あおい')).toContainText('オーナー');
  await expect(member(sora.page, 'そら').first()).toContainText('そら（あなた）見るだけ');
  await expect(sora.page.getByRole('button', { name: '人を招く' })).toHaveCount(0);
  await expect(sora.page.getByText('まだ何もありません。')).toBeVisible();
  await look(sora.page, '15-vault-member');

  // 自分だけの保管庫には、いままでのものが入っている
  await sora.page.getByRole('link', { name: '一覧' }).click();
  await add(sora.page, { 製品の名前: '架空のケトル' });
  await openVault(sora.page, '自分');
  await expect(sora.page.getByText('あなただけが見られます。')).toBeVisible();
  await expect(sora.page.getByRole('link', { name: '架空のケトル' })).toBeVisible();
  await look(sora.page, '16-vault-personal');

  // 知らないアドレスを開いても、壊れない
  await sora.page.goto('/settings/vaults/unknown');
  await expect(sora.page.getByText('この保管庫は見つかりません。')).toBeVisible();
  await look(sora.page, '17-missing');

  for (const { page, errors } of [aoi, sora]) {
    await expect(page.locator('body')).not.toContainText('家族');
    expect(errors).toEqual([]);
    await page.context().close();
  }
});

test('古い画面が残した端末でも、開くボタンで、入っている保管庫のすべてが開く', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const aoi = await person(browser, 'e2e-154@example.com');
  await create(aoi, HOME);
  await create(aoi, CAMP);
  // 共有の鍵を知らない画面は、端末の行を、その項目なしで書き直す
  await aoi.page.evaluate(async () => {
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
    const store = database.transaction('devices', 'readwrite').objectStore('devices');
    const found = (await done(store.get('current'))) as { device: { households?: unknown } };
    delete found.device.households;
    const saved = store.keyPath === null ? store.put(found, 'current') : store.put(found);
    await done(saved);
    database.close();
  });
  await aoi.page.goto('/');
  await expect(aoi.page.getByText('共有の保管庫の鍵を開くと')).toBeVisible();
  await look(aoi.page, '18-locked-bar');
  await aoi.page.getByRole('link', { name: '見る', exact: true }).click();
  await expect(aoi.page.getByRole('heading', { name: '共有の保管庫' })).toBeVisible();
  await expect(aoi.page.getByText('名前を開けない')).toHaveCount(0);
  await look(aoi.page, '19-locked');
  await press(aoi.page, '共有の保管庫を開く');
  await openKeys(aoi);
  await expect(aoi.page.getByRole('heading', { name: `${HOME}の保管庫` })).toBeVisible();
  await openSettings(aoi.page);
  await expect(row(aoi.page, HOME)).toBeVisible();
  await expect(row(aoi.page, CAMP)).toBeVisible();
  expect(aoi.errors).toEqual([]);
  await aoi.page.context().close();
});

test('作れたか分からないまま送り直して断られたら、理由を出す', async ({ browser }) => {
  const aoi = await person(browser, 'e2e-155@example.com');
  const { page } = aoi;
  let asked = 0;
  await page.route('**/api/shared', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    asked += 1;
    if (asked === 1) return route.abort();
    return route.fulfill({ status: 409, json: { error: 'key_pair_changed' } });
  });
  await openSettings(page);
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await page.getByLabel('保管庫の名前').fill(HOME);
  await page.getByLabel('あなたの名前').fill('あおい');
  await page.getByRole('button', { name: '作る', exact: true }).click();
  await openKeys(aoi);
  await expect(heading(page, '保管庫を作れたか確かめられません')).toBeVisible();
  await press(page, 'もう一度確かめる');
  await expect(page.getByRole('alert').filter({ hasText: /./ })).toBeVisible();
  await expect(page.getByLabel('保管庫の名前')).toHaveValue(HOME);
  await page.context().close();
});
