// 試験中の案内と、待機リスト: 申し込む、運営者が使えるようにする・消す。アドレスは架空のもの
import { expect, type Page, test } from '@playwright/test';
import { finish, openKeys, person } from './support/household.ts';
import { ENTRY, fits, heading, press } from './support/identity.ts';

const WIDTHS = [320, 390, 1200];

/** どの幅でも横にはみ出さない。WAITLIST_SHOTS に置き場所を渡したときだけ、写真も撮る */
async function look(page: Page, name: string) {
  const directory = process.env.WAITLIST_SHOTS;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

const mailsTo = async (email: string) => {
  const mails = await fetch(`http://127.0.0.1:8791/emails?to=${encodeURIComponent(email)}`);
  return (await mails.json()) as { subject: string; text: string }[];
};

const row = (page: Page, email: string) => page.getByRole('listitem').filter({ hasText: email });

async function join(page: Page, email: string) {
  await page.goto('/waitlist');
  await page.getByLabel('メールアドレス').fill(email);
  await page.getByRole('button', { name: '送る', exact: true }).click();
  await expect(page.getByText('受け付けました')).toBeVisible();
}

test('入口の案内から申し込める。許しているかどうかで、文は変わらない', async ({ page }) => {
  await page.goto('/');
  await expect(heading(page, ENTRY)).toBeVisible();
  await expect(page.getByText('いまは試験中です')).toBeVisible();
  await expect(page.getByRole('link', { name: 'できることと使い方' })).toHaveAttribute(
    'href',
    '/about/',
  );
  await look(page, '1-entry');
  await page.getByRole('link', { name: '使ってみたい方はこちら' }).click();
  await expect(heading(page, '使えるようになったら')).toBeFocused();
  await expect(page.getByText('180 日たつと消えます')).toBeVisible();
  await look(page, '2-waitlist');
  await page.getByLabel('メールアドレス').fill('waitlist@');
  await page.keyboard.press('Enter');
  await expect(page.getByText('メールアドレスの形を確かめてください')).toBeVisible();
  await look(page, '3-invalid');
  await page.getByLabel('メールアドレス').fill('waitlist-visitor@example.com');
  await page.keyboard.press('Enter');
  await expect(page.getByText('受け付けました')).toBeVisible();
  // 押したボタンは消えるので、結果に移る
  await expect(page.getByRole('status').filter({ hasText: '受け付けました' })).toBeFocused();
  await look(page, '4-accepted');
  expect(await mailsTo('waitlist-visitor@example.com')).toEqual([]);
  await press(page, '戻る');
  await expect(heading(page, ENTRY)).toBeVisible();

  const said = [];
  for (const email of ['waitlist-visitor@example.com', 'e2e-401@example.com']) {
    await page.getByLabel('メールアドレス').fill(email);
    await press(page, 'ログイン用のコードを送る');
    await expect(heading(page, 'メールのコードを')).toBeVisible();
    await expect(page.getByText('運営者が許したアドレスの方だけです')).toBeVisible();
    said.push((await page.getByRole('main').innerText()).replace(email, '').replace(/\d+ 秒/, ''));
    if (said.length === 1) await look(page, '5-code');
    await press(page, '戻る');
  }
  expect(said[0]).toBe(said[1]);
});

test('受け付けていないときと、上限のときは、そう伝える', async ({ page }) => {
  await page.route('**/api/identity/waitlist', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 429, json: { error: 'daily_limit_reached' } })
      : route.fulfill({ status: 204 }),
  );
  await page.goto('/waitlist');
  await page.getByLabel('メールアドレス').fill('waitlist-full@example.com');
  await page.getByRole('button', { name: '送る', exact: true }).click();
  await expect(page.getByText('いまは受け付けられません')).toBeVisible();
  await look(page, '6-full');

  await page.route('**/api/identity/waitlist', (route) =>
    route.fulfill({ status: 404, json: { error: 'not_found' } }),
  );
  await page.reload();
  await expect(page.getByText('いまは受け付けていません')).toBeVisible();
  await expect(page.getByLabel('メールアドレス')).toHaveCount(0);
  await look(page, '7-closed');
});

test('招待のリンクから来た人には、画面を移るリンクを出さない', async ({ page }) => {
  await page.goto('/join#broken');
  await expect(page.getByText('招待のリンクを開きました')).toBeVisible();
  await expect(page.getByText('招待のリンクをくれた方に')).toBeVisible();
  await expect(page.getByRole('link', { name: '使ってみたい方はこちら' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'できることと使い方' })).toHaveCount(0);
  await look(page, '8-invited');
});

test('運営者が、待っている人を使えるようにするか、消す', async ({ browser, page: visitor }) => {
  test.setTimeout(120_000);
  const [welcome, unwanted] = ['waitlist-welcome@example.com', 'waitlist-unwanted@example.com'];
  await join(visitor, welcome);
  await join(visitor, unwanted);
  const owner = await person(browser, 'e2e-402@example.com');
  const { page } = owner;
  // ログインしている人には、待機リストの番地を残さない
  await page.goto('/waitlist');
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByRole('link', { name: /使える人/ })).toContainText(/[0-9]+ 人が、使える/);
  await look(page, '9-settings');

  // テストの許可リストは数百人いて、並んで流すテストも人を足す。人数の上限と、この 2 人だけを見せる
  await page.route('**/api/identity/people', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as { people: { email: string }[] };
    const people = body.people.filter(({ email }) =>
      [welcome, 'e2e-402@example.com'].includes(email),
    );
    await route.fulfill({ response, json: { people, limit: 8 } });
  });
  await page.getByRole('link', { name: /使える人/ }).click();
  await expect(row(page, welcome)).toContainText('に申し込み');
  await look(page, '10-people');

  await page.getByRole('button', { name: `${unwanted} を消す` }).click();
  await expect(page.getByText('申し込みがなかったことに')).toBeFocused();
  await look(page, '11-dismiss');
  await page.getByRole('button', { name: `${unwanted} を消す` }).click();
  await expect(page.getByText('待っている人から消しました')).toBeVisible();
  await expect(page.getByRole('button', { name: `${unwanted} を使えるようにする` })).toHaveCount(0);

  // 断られたら、鍵の画面から戻った所に、理由が 1 つだけ出る
  await page.route('**/api/identity/people/waitlist/approve', (route) =>
    route.fulfill({ status: 409, json: { error: 'people_limit_reached' } }),
  );
  await page.getByRole('button', { name: `${welcome} を使えるようにする` }).click();
  await openKeys(owner);
  await expect(page.getByRole('alert').filter({ hasText: '上限' })).toHaveCount(1);
  await expect(page.getByRole('alert').filter({ hasText: '上限' })).toBeInViewport();
  await look(page, '15-refused');
  await page.unroute('**/api/identity/people/waitlist/approve');
  expect(owner.errors.splice(0)).toEqual([expect.stringContaining('409')]);

  await page.getByRole('button', { name: `${welcome} を使えるようにする` }).click();
  await expect(page.getByText('本人に、メールで知らせます')).toBeVisible();
  await look(page, '12-unlock');
  await openKeys(owner);
  await expect(page.getByText('使えるようにしました')).toBeVisible();
  await expect(row(page, welcome)).toContainText('まだ登録していません');
  await expect(row(page, welcome)).not.toContainText('まだ送れていません');
  await look(page, '13-approved');
  const mails = await mailsTo(welcome);
  expect(mails.map(({ subject }) => subject)).toEqual(['くらし台帳を使えるようになりました']);
  expect(mails[0]?.text).toContain('http://localhost:');

  // 知らせを送れなかったとき
  await page.route('**/api/identity/people/waitlist', async (route) => {
    const allowed = await page.request.get('/api/identity/people');
    const { people } = (await allowed.json()) as {
      people: { email: string; removableId: string | null }[];
    };
    const unsent = people.flatMap((one) => (one.email === welcome ? (one.removableId ?? []) : []));
    await route.fulfill({ json: { count: 0, people: [], unsent, full: true } });
  });
  await page.reload();
  await expect(row(page, welcome)).toContainText('まだ送れていません');
  await expect(page.getByText('新しい申し込みを断っています')).toBeVisible();
  await look(page, '14-unsent');
  await finish([owner]);
});
