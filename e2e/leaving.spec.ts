// 外す・下げる・抜ける・なくすを、3 人の端末で確かめる (docs/stage-5.md)。名前と製品は架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import { fits, heading, press, signUp, storedOnDevice } from './support/identity.ts';
import { button, heldOnDevice, pressReady, sent, title } from './support/library.ts';

const HOME = 'みどり家';
const WIDTHS = [320, 390, 1200];

interface Person {
  readonly page: Page;
  readonly recoveryKey: string;
  /** 画面で起きたエラー。つながらない間の、通信の失敗は数えない */
  readonly errors: string[];
}

async function person(browser: Browser, email: string): Promise<Person> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const account = await signUp(page, email);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('ERR_INTERNET_DISCONNECTED')) {
      errors.push(message.text());
    }
  });
  return { page, errors, ...account };
}

/** どの幅でも横にはみ出さない。LEAVING_SHOTS に置き場所を渡したときだけ、写真も撮る */
async function look(page: Page, name: string) {
  const directory = process.env.LEAVING_SHOTS;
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
  await button(page, '開く').click();
}

const vaultRow = (page: Page, name = HOME) =>
  page.getByRole('link', { name: new RegExp(`^${name} `) });
const member = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp(`^${name}`) });
const choice = (page: Page, name: string, value: string) =>
  page.getByRole('group', { name: new RegExp(`^${name}`) }).getByRole('radio', { name: value });

/** 開き直して、保管庫の画面を出す */
async function openVault({ page }: Person, name = HOME) {
  await page.goto('/settings');
  await vaultRow(page, name).click();
  await expect(title(page, `${name}の保管庫`)).toBeVisible();
}

async function openProduct({ page }: Person, name: string) {
  await page.goto('/list');
  await page.getByRole('link', { name }).click();
  await expect(title(page, name)).toBeVisible();
}

async function admit(owner: Person, guest: Person, memberName: string) {
  await openVault(owner);
  await press(owner.page, '人を招く');
  await owner.page.getByRole('radio', { name: '編集できる' }).check();
  await press(owner.page, 'リンクを作る');
  await openKeys(owner);
  const link = await owner.page.getByLabel('招待のリンク', { exact: true }).inputValue();
  await press(owner.page, '渡しました');
  await guest.page.goto(link);
  await guest.page.getByLabel('あなたの名前').fill(memberName);
  await press(guest.page, '参加を申し込む');
  await openKeys(guest);
  await expect(guest.page.getByText('参加を申し込みました')).toBeVisible();
  await openVault(owner);
  await press(owner.page, '申し込みを見る');
  await openKeys(owner);
  await press(owner.page, '参加を認める');
  await expect(owner.page.getByText('参加を認めました')).toBeVisible();
  await guest.page.goto('/settings');
  await expect(vaultRow(guest.page)).toContainText('編集できる');
}

/** 共有の保管庫に入れる */
async function share({ page }: Person, name: string) {
  await page.goto('/');
  await pressReady(page, '登録');
  await page.getByRole('button', { name: /^製品/ }).click();
  await page.getByLabel('製品の名前', { exact: true }).fill(name);
  await page.getByRole('radio', { name: `${HOME}（共有）` }).check();
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await sent(page);
}

/** 製品の画面から、名前を書き直す */
async function renameProduct(page: Page, name: string) {
  await pressReady(page, '編集');
  await page.getByLabel('製品の名前', { exact: true }).fill(name);
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
}

/** 保管庫を作る */
async function found(owner: Person) {
  const { page } = owner;
  await page.goto('/settings');
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await page.getByLabel('保管庫の名前').fill(HOME);
  await page.getByLabel('あなたの名前').fill('あおい');
  await button(page, '作る').click();
  await openKeys(owner);
  await expect(title(page, `${HOME}の保管庫`)).toBeVisible();
}

/** 3 人の保管庫に、製品を 1 つ入れたところまで */
async function three(browser: Browser, emails: readonly [string, string, string]) {
  const [aoi, sora, umi] = [
    await person(browser, emails[0]),
    await person(browser, emails[1]),
    await person(browser, emails[2]),
  ];
  await found(aoi);
  await admit(aoi, sora, 'そら');
  await admit(aoi, umi, 'うみ');
  await share(aoi, '架空の炊飯器');
  for (const guest of [sora, umi]) await openProduct(guest, '架空の炊飯器');
  return { aoi, sora, umi };
}

async function finish(people: readonly Person[]) {
  for (const { page, errors } of people) {
    expect(errors).toEqual([]);
    await page.context().close();
  }
}

test('つながらない間に外された端末は、控えと鍵を消し、送っていない変更だけを残して決めてもらう', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { aoi, sora, umi } = await three(browser, [
    'e2e-156@example.com',
    'e2e-157@example.com',
    'e2e-158@example.com',
  ]);
  await sora.page.context().setOffline(true);
  await renameProduct(sora.page, '架空の炊飯器 (そらの控え)');

  await openVault(aoi);
  await look(aoi.page, '01-vault-owner');
  await member(aoi.page, 'そら').click();
  await look(aoi.page, '02-member');
  await press(aoi.page, 'この保管庫から外す');
  await expect(choice(aoi.page, 'そら', '外す')).toBeChecked();
  await expect(choice(aoi.page, 'うみ', '残す')).toBeChecked();
  await look(aoi.page, '03-remove');
  await press(aoi.page, '外して鍵を入れ替える');
  await openKeys(aoi);
  await expect(aoi.page.getByText('そらさんを外しました。鍵も新しくしました。')).toBeVisible();
  await expect(member(aoi.page, 'そら')).toHaveCount(0);
  await look(aoi.page, '04-removed');

  // 残った人は、何も聞かれずに、新しい鍵で書いたものを読み、書ける
  await share(aoi, '新しい鍵の掃除機');
  await openProduct(umi, '新しい鍵の掃除機');
  await renameProduct(umi.page, '新しい鍵の掃除機 (うみ)');
  await sent(umi.page);
  await openProduct(aoi, '新しい鍵の掃除機 (うみ)');

  await sora.page.context().setOffline(false);
  await expect(
    sora.page.getByText(`${HOME}の保管庫から外れました。中のものは、この端末からも消しました。`),
  ).toBeVisible();
  await sora.page.goto('/list');
  await expect(sora.page.getByRole('link', { name: '掃除機' })).toHaveCount(0);
  await look(sora.page, '05-departed');
  await expect.poll(async () => (await heldOnDevice(sora.page)).unsent).toBe(1);
  expect((await heldOnDevice(sora.page)).products).toBe(0);
  await sora.page.goto('/unsent');
  await expect(sora.page.getByText('もう入っていない保管庫の変更')).toBeVisible();
  await look(sora.page, '06-leftovers');
  // 開き直さなくても、続けて送る
  const put = sora.page.waitForResponse((response) => response.request().method() === 'PUT');
  await sora.page.getByRole('button', { name: /自分だけの保管庫に入れる$/ }).click();
  expect((await put).status()).toBe(200);
  await expect(sora.page.getByText('もう入っていない保管庫の変更')).toHaveCount(0);
  await openProduct(sora, '架空の炊飯器 (そらの控え)');
  await sent(sora.page);
  // 決め終わったら、鍵も端末から消える
  await expect.poll(async () => (await heldOnDevice(sora.page)).vaults).toBe(1);
  await expect
    .poll(async () => (await storedOnDevice(sora.page)).text)
    .not.toMatch(/"households":\[\{/);
  await sora.page.goto('/settings');
  await expect(vaultRow(sora.page, '自分')).toBeVisible();
  await expect(vaultRow(sora.page)).toHaveCount(0);
  // つながった直後に、外れたと知る前に送ったものは断られる
  expect(sora.errors.splice(0).every((text) => text.includes('status of 404'))).toBe(true);
  await finish([aoi, sora, umi]);
});

test('下げられた端末は送信待ちを脇に置く。抜けると入れ替えを頼み、空にしてなくせる', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { aoi, sora, umi } = await three(browser, [
    'e2e-175@example.com',
    'e2e-176@example.com',
    'e2e-177@example.com',
  ]);
  const asked: string[] = [];
  aoi.page.on('request', (request) => {
    if (request.method() !== 'GET') asked.push(`${request.method()} ${request.url()}`);
  });
  await umi.page.context().setOffline(true);
  await renameProduct(umi.page, '架空の炊飯器 (うみの控え)');

  // 下げるのは、鍵を開かずにできる
  await openVault(aoi);
  await member(aoi.page, 'うみ').click();
  await aoi.page.getByRole('radio', { name: '見るだけ' }).check();
  await expect(aoi.page.getByText('これからも見られます。')).toBeVisible();
  await look(aoi.page, '07-lower');
  await button(aoi.page, '保存').click();
  await expect(member(aoi.page, 'うみ')).toContainText('見るだけ');
  await expect(aoi.page.getByText('うみさんのできることが「見るだけ」になりました')).toBeVisible();
  await look(aoi.page, '08-lowered');

  await umi.page.context().setOffline(false);
  await expect(umi.page.getByText('この保管庫では「見るだけ」になったので')).toBeVisible();
  await look(umi.page, '09-view-only');
  await button(umi.page, '自分だけの保管庫に入れる').click();
  // 共有のほうは、サーバーにある内容に戻る
  await expect(title(umi.page, '架空の炊飯器')).toBeVisible();
  await openProduct(umi, '架空の炊飯器 (うみの控え)');
  await umi.page.goto('/list');
  await expect(umi.page.getByRole('link', { name: '架空の炊飯器' })).toHaveCount(2);
  await openVault(umi);
  await expect(umi.page.getByText('この保管庫は「見るだけ」です。')).toBeVisible();
  await look(umi.page, '10-vault-viewer');

  // 上げるのは、鍵を開いてから
  await member(aoi.page, 'うみ').click();
  await aoi.page.getByRole('radio', { name: '編集できる' }).check();
  await button(aoi.page, '保存').click();
  await openKeys(aoi);
  await expect(aoi.page.getByText('できることを変えました。')).toBeVisible();

  // 抜ける。抜けた人の名前を出して、入れ替えを頼む
  await openVault(sora);
  await press(sora.page, '抜ける');
  await look(sora.page, '11-leave');
  await button(sora.page, '抜ける').click();
  await expect(sora.page.getByText(`${HOME}の保管庫から抜けました。`)).toBeVisible();
  await expect(vaultRow(sora.page)).toHaveCount(0);
  await look(sora.page, '12-left');
  await aoi.page.goto('/');
  await expect(aoi.page.getByText('そらさんが抜けました。鍵を入れ替えてください')).toBeVisible();
  await look(aoi.page, '13-bar-left');
  await aoi.page.getByRole('link', { name: '見る', exact: true }).click();
  await look(aoi.page, '14-vault-left');
  await press(aoi.page, '鍵を入れ替える');
  await look(aoi.page, '15-rotate');
  await press(aoi.page, '鍵を入れ替える');
  await openKeys(aoi);
  await expect(aoi.page.getByText('鍵を新しくしました。')).toBeVisible();
  // 前の鍵の記録を、オーナーの端末が書き直す
  await expect.poll(() => asked.filter((it) => it.startsWith('PUT')).length).toBe(1);

  await press(aoi.page, '名前を変える');
  await aoi.page.getByLabel('保管庫の名前').fill('あおぞら家');
  await look(aoi.page, '16-names');
  await button(aoi.page, '保存').click();
  await expect(title(aoi.page, 'あおぞら家の保管庫')).toBeVisible();
  await umi.page.goto('/settings');
  await expect(vaultRow(umi.page, 'あおぞら家')).toContainText('編集できる');

  // なくす
  await openVault(umi, 'あおぞら家');
  await press(umi.page, '抜ける');
  await button(umi.page, '抜ける').click();
  await expect(umi.page.getByText('あおぞら家の保管庫から抜けました。')).toBeVisible();
  await openVault(aoi, 'あおぞら家');
  await press(aoi.page, '保管庫をなくす');
  await look(aoi.page, '17-disband');
  await button(aoi.page, 'なくす').click();
  await openKeys(aoi);
  await expect(aoi.page.getByRole('alert').filter({ hasText: '中' })).toBeVisible();
  await look(aoi.page, '18-not-empty');
  await openProduct(aoi, '架空の炊飯器');
  await pressReady(aoi.page, 'この製品を消す');
  await pressReady(aoi.page, '消す');
  await expect(aoi.page.getByText('を消しました')).toBeVisible();
  await openVault(aoi, 'あおぞら家');
  await press(aoi.page, '保管庫をなくす');
  await button(aoi.page, 'なくす').click();
  await openKeys(aoi);
  await expect(aoi.page.getByText('あおぞら家の保管庫はなくなりました。')).toBeVisible();
  await expect(vaultRow(aoi.page, 'あおぞら家')).toHaveCount(0);
  await look(aoi.page, '19-disbanded');
  // 断られた書き込みと、なくした直後に聞いた分は、ブラウザーが画面のエラーとして書く
  for (const { errors } of [aoi, umi]) {
    const refused = errors.splice(0);
    expect(refused.every((text) => /status of (403|404|409)/.test(text))).toBe(true);
  }
  await finish([aoi, sora, umi]);
});

test('サーバーを前の時点に戻した後は、オーナーが 1 人ずつ選ぶまで、ほかの人は開けない', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-159@example.com');
  const umi = await person(browser, 'e2e-199@example.com');
  await found(aoi);
  await admit(aoi, umi, 'うみ');
  await share(aoi, '架空の炊飯器');
  await openProduct(umi, '架空の炊飯器');
  // 運営者が付ける印と世代を、届いたことにする。サーバーの側は、apps/worker のテストで確かめる
  for (const { page } of [aoi, umi]) {
    await page.route('**/api/shared', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const json = (await response.json()) as { households: object[] };
      const households = json.households.map((household) => ({
        ...household,
        ...{ needsCheck: true, versionFloor: 1000 },
      }));
      return route.fulfill({ response, json: { ...json, households } });
    });
  }
  await umi.page.goto('/list');
  await expect(
    umi.page.getByText(`${HOME}の保管庫は、オーナーの確かめを待っています`),
  ).toBeVisible();
  // 端末の控えは、そのまま見られる
  await expect(umi.page.getByRole('link', { name: '架空の炊飯器' })).toBeVisible();
  await look(umi.page, '20-bar-checking');
  await umi.page.getByRole('link', { name: '見る', exact: true }).click();
  await expect(button(umi.page, '共有の保管庫を開く')).toHaveCount(0);
  await look(umi.page, '21-checking');

  await aoi.page.goto('/');
  await expect(aoi.page.getByText(`${HOME}の保管庫の人を、確かめ直してください`)).toBeVisible();
  await aoi.page.getByRole('link', { name: '見る', exact: true }).click();
  await look(aoi.page, '22-check');
  await press(aoi.page, '人を確かめ直す');
  await expect(choice(aoi.page, 'うみ', '残す')).not.toBeChecked();
  await expect(choice(aoi.page, 'うみ', '外す')).not.toBeChecked();
  await press(aoi.page, '鍵を入れ替える');
  await expect(aoi.page.getByText('まだ選んでいない人がいます。')).toBeVisible();
  await look(aoi.page, '23-check-people');
  await finish([aoi, umi]);
});
