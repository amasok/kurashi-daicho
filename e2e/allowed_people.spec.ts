// 設定の「使える人」: 運営者が足す、足された人が登録する、外す。アドレスは架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import { finish, found, openKeys, person } from './support/household.ts';
import { ENTRY, fits, heading, press } from './support/identity.ts';

const WIDTHS = [320, 390, 1200];

/** どの幅でも横にはみ出さない。PEOPLE_SHOTS に置き場所を渡したときだけ、写真も撮る */
async function look(page: Page, name: string) {
  const directory = process.env.PEOPLE_SHOTS;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

/** 秘密の値にあるアドレスの人は、運営者になる */
async function operator(browser: Browser, email: string, invited: string) {
  const owner = await person(browser, email);
  await owner.page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  // テストの許可リストは 400 人いて、並んで流すテストも人を足す。自分と、足す相手だけを見せる
  await owner.page.route('**/api/identity/people', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as { people: { email: string }[] };
    const people = body.people.filter((one) => [email, invited].includes(one.email));
    await route.fulfill({ response, json: { people, limit: 8 } });
  });
  return owner;
}

const row = (page: Page, email: string) => page.getByRole('listitem').filter({ hasText: email });

async function add(owner: Awaited<ReturnType<typeof operator>>, email: string) {
  await owner.page.getByLabel('足す人のメールアドレス').fill(email);
  await owner.page.getByRole('button', { name: '足す', exact: true }).click();
  await openKeys(owner);
}

test('運営者が足した人だけが登録でき、登録すると「使っています」になる', async ({ browser }) => {
  test.setTimeout(120_000);
  const email = 'people-newcomer@example.com';
  const owner = await operator(browser, 'e2e-351@example.com', email);
  const { page } = owner;
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByRole('link', { name: /使える人/ })).toBeVisible();
  await look(page, '1-settings');
  await page.getByRole('link', { name: /使える人/ }).click();
  await expect(page.getByText('まだいません')).toBeVisible();
  await look(page, '2-empty');

  await page.getByLabel('足す人のメールアドレス').fill('people-newcomer@');
  await page.getByRole('button', { name: '足す', exact: true }).click();
  await expect(page.getByText('メールアドレスの形を確かめてください')).toBeVisible();
  await page.getByLabel('足す人のメールアドレス').fill(email);
  await page.keyboard.press('Enter');
  await expect(page.getByText('相手には、メールを送りません')).toBeVisible();
  await look(page, '3-unlock');
  await openKeys(owner);
  await expect(page.getByText('足しました')).toBeVisible();
  await expect(row(page, email)).toContainText('まだ登録していません');
  await look(page, '4-added');
  await press(page, `${email} に送る文をコピー`);
  await expect(page.getByText('コピーしました')).toBeVisible();
  const message = await page.evaluate(() => navigator.clipboard.readText());
  expect(message).toContain('http://localhost:8790/');
  expect(message).toContain(email);

  // もう一度足しても、増えない
  await add(owner, email);
  await expect(page.getByText('このアドレスの人は、もう使えます')).toBeVisible();
  await expect(row(page, email)).toHaveCount(1);
  // 断られたことは、ブラウザも記録する
  expect(owner.errors.splice(0)).toEqual([expect.stringContaining('409')]);

  const guest = await person(browser, email);
  await guest.page.getByRole('link', { name: '設定' }).click();
  await expect(guest.page.getByText(email)).toBeVisible();
  await expect(guest.page.getByRole('link', { name: /使える人/ })).toHaveCount(0);
  await guest.page.goto('/settings/people');
  await expect(guest.page.getByRole('heading', { name: '使える人' })).toHaveCount(0);
  // 運営者でない人には、運営者に伝えるように言う
  await found(guest);
  await press(guest.page, '人を招く');
  await expect(guest.page.getByText('メールアドレスを運営者に伝えて')).toBeVisible();

  await page.reload();
  await expect(row(page, email)).toContainText('使っています');
  await expect(page.getByRole('button', { name: `${email} を外す` })).toHaveCount(0);
  await expect(page.getByText('ここからは外せません。止めるには')).toBeVisible();
  await look(page, '5-using');
  await finish([owner, guest]);
});

test('登録する前なら外せて、コードが届かなくなる', async ({ browser, page: stranger }) => {
  test.setTimeout(120_000);
  const email = 'people-mistaken@example.com';
  const owner = await operator(browser, 'e2e-352@example.com', email);
  const { page } = owner;
  await page.goto('/settings/people');
  await add(owner, email);
  const remove = page.getByRole('button', { name: `${email} を外す` });
  await remove.click();
  await expect(page.getByText('外すと、このアドレスでは')).toBeFocused();
  await look(page, '6-remove');
  await row(page, email).getByRole('button', { name: '戻る' }).click();
  await expect(row(page, email)).toHaveCount(1);
  await remove.click();
  // 外す直前に登録されていた。聞き直しても、理由とフォーカスを残す
  await page.route('**/api/identity/people/remove', (route) =>
    route.fulfill({ status: 409, json: { error: 'person_in_use' } }),
  );
  const reloaded = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/identity/people',
  );
  await remove.click();
  await reloaded;
  await expect(page.getByText('もう使っているので')).toBeVisible();
  await expect(page.getByRole('heading', { name: '足した人' })).toBeFocused();
  expect(owner.errors.splice(0)).toEqual([expect.stringContaining('409')]);
  await page.unroute('**/api/identity/people/remove');
  // 外した後に聞き直せなくても、外した人は残らない
  await page.route('**/api/identity/people', (route) => route.abort());
  await remove.click();
  await expect(page.getByText(`${email} を外しました`)).toBeVisible();
  await expect(page.getByText('まだいません')).toBeVisible();
  await expect(page.getByText('処理しています')).toHaveCount(0);
  await look(page, '7-removed');
  // 画面が替わるより後に、記録が届くことがある
  await expect.poll(() => owner.errors).toEqual([expect.stringContaining('ERR_FAILED')]);
  owner.errors.splice(0);

  await stranger.goto('/');
  await expect(heading(stranger, ENTRY)).toBeVisible();
  await stranger.getByLabel('メールアドレス').fill(email);
  await press(stranger, 'ログイン用のコードを送る');
  await expect(heading(stranger, 'メールのコードを')).toBeVisible();
  const mails = await fetch(`http://127.0.0.1:8791/emails?to=${encodeURIComponent(email)}`);
  expect(await mails.json()).toEqual([]);
  await finish([owner]);
});
