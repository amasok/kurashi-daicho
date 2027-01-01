// 設定の「AI のエージェント」: つなぐ、見る、読ませる、やめる
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { fits, heading, openSecurity, press, signUp, HOME } from './support/identity.ts';
import { add, tab } from './support/library.ts';

const API = '**/api/agent/tokens**';
const NAME = 'お手伝いさん';

async function openAgents(page: Page) {
  await page.getByRole('link', { name: '設定' }).click();
  await page.getByRole('link', { name: /AI のエージェント/ }).click();
  await expect(heading(page, 'AI のエージェント')).toBeVisible();
}

async function openKeys(page: Page, recoveryKey: string) {
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
}

/** 名前を入れて、鍵を開くところまで進む */
async function connect(page: Page, recoveryKey: string, name = NAME) {
  await press(page, 'エージェントをつなぐ');
  await page.getByLabel('名前').fill(name);
  await press(page, '接続用の文字列を作る');
  await openKeys(page, recoveryKey);
}

const tokenOf = (page: Page) => page.getByLabel('接続用の文字列').inputValue();

/** ブラウザに残したもの。どれにも文字列が入っていないことを見る */
const kept = async (page: Page, context: BrowserContext) =>
  JSON.stringify([
    await context.storageState({ indexedDB: true }),
    await page.evaluate(() => [
      JSON.stringify(sessionStorage),
      JSON.stringify(history.state),
      location.href,
    ]),
  ]);

test('つないで文字列をコピーし、見て、やめる。どの画面もはみ出さない', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey } = await signUp(page, 'e2e-130@example.com');
  const bodies: string[] = [];
  page.on('request', (request) => bodies.push(request.url(), request.postData() ?? ''));

  await openAgents(page);
  await expect(page.getByText('つないでいるエージェントは、ありません')).toBeVisible();
  await fits(page);
  await press(page, 'エージェントをつなぐ');
  await expect(page.getByLabel('閲覧')).toBeChecked();
  await expect(page.getByLabel('閲覧')).toBeDisabled();
  await expect(page.getByLabel('追加')).not.toBeChecked();
  await expect(page.getByLabel('削除')).not.toBeChecked();
  await press(page, '接続用の文字列を作る');
  await expect(page.getByText('どのエージェントかが分かる名前を')).toBeVisible();
  await fits(page);
  const long = 'とても長い名前のお手伝いさん'.repeat(3).slice(0, 40);
  await page.getByLabel('名前').fill(long);
  await page.getByLabel('追加').check();
  await page.getByLabel('削除').check();
  await press(page, '接続用の文字列を作る');
  await expect(heading(page, '先に、鍵を開いてください')).toBeVisible();
  await fits(page);
  // 戻っても、入れたものが残る
  await press(page, '戻る');
  await expect(page.getByLabel('名前')).toHaveValue(long);
  await expect(page.getByLabel('削除')).toBeChecked();
  await press(page, '接続用の文字列を作る');
  await openKeys(page, recoveryKey);

  await expect(heading(page, `${long} の設定に貼り付けてください`)).toBeVisible();
  await fits(page);
  const token = await tokenOf(page);
  expect(token).toMatch(/^trs_[A-Za-z0-9_-]{43}$/);
  await expect(page.getByLabel('接続先')).toHaveValue('http://localhost:8790/mcp');
  await press(page, '文字列をコピー');
  await expect(page.getByText('コピーしました')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(token);
  expect(await kept(page, context)).not.toContain(token.slice(4));

  await press(page, '貼り付けました');
  const card = page.getByRole('listitem').filter({ hasText: long });
  await expect(card).toContainText('できること：閲覧、追加、削除');
  await expect(card).toContainText('最後に使った日：まだありません');
  await fits(page);
  expect(await page.content()).not.toContain(token);
  // 戻る操作でも、もう出ない
  await page.goBack();
  await expect(page.getByLabel('接続用の文字列')).toHaveCount(0);
  await openAgents(page);

  await press(page, 'つなぐのをやめる');
  await page.getByRole('button', { name: 'やめる', exact: true }).click();
  await expect(page.getByText('つないでいるエージェントは、ありません')).toBeVisible();
  const sent = bodies.join('\n');
  expect(sent).not.toContain(token.slice(4));
  expect(sent).not.toContain(long);
});

test('応答が届かなくても、同じ文字列を送り直して見せる', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-131@example.com');
  await openAgents(page);
  const sent: (string | null)[] = [];
  let lost = false;
  await page.route(API, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent.push(route.request().postData());
    if (lost) return route.fallback();
    lost = true;
    await route.fetch();
    return route.abort();
  });
  await connect(page, recoveryKey);
  await expect(heading(page, 'つなげたか確かめられません')).toBeVisible();
  await press(page, 'もう一度確かめる');
  await expect(page.getByLabel('接続用の文字列')).toHaveValue(/^trs_/);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  await press(page, '貼り付けました');
  await expect(page.getByRole('heading', { name: NAME })).toHaveCount(1);
});

test('オフラインでは、つなぐことも、やめることもできず、理由を出す', async ({ page, context }) => {
  const { recoveryKey } = await signUp(page, 'e2e-132@example.com');
  await openAgents(page);
  await connect(page, recoveryKey);
  await press(page, '貼り付けました');
  await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
  await context.setOffline(true);
  await expect(
    page.getByText('オフラインなので、つなぐことも、止めることもできません'),
  ).toBeVisible();
  for (const name of ['エージェントをつなぐ', `${NAME}をつなぐのをやめる`]) {
    await expect(page.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
  }
  await page.getByRole('button', { name: `${NAME}をつなぐのをやめる` }).click({ force: true });
  await expect(page.getByRole('button', { name: 'やめる', exact: true })).toHaveCount(0);
});

test('鍵を変えた後に、つないだままの数を見せて案内する。ほかをすべてログアウトすると止まる', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-133@example.com');
  await openAgents(page);
  await connect(page, recoveryKey);
  await press(page, '貼り付けました');
  await openSecurity(page);
  await press(page, '復旧キーを作り直す');
  await openKeys(page, recoveryKey);
  const next = (await page.locator('.recovery-key').innerText()).replace(/\s+/g, ' ').trim();
  await press(page, '控えました');
  await page.getByLabel('新しい復旧キーの最後の 4 文字').fill(next.slice(-4));
  await press(page, 'この復旧キーに替える');
  await expect(page.getByText('AI のエージェントを 1 つつないでいます')).toBeVisible();
  await press(page, 'エージェントを確かめる');
  await expect(page.getByRole('heading', { name: NAME })).toBeVisible();

  await openSecurity(page);
  await press(page, 'ほかの端末をすべてログアウト');
  await expect(page.getByText('AI のエージェントも、すべて止まります')).toBeVisible();
  await openKeys(page, next);
  await expect(page.getByText('エージェントがあれば、それも止めました')).toBeVisible();
  await page.goto('/settings/agents');
  await expect(page.getByText('つないでいるエージェントは、ありません')).toBeVisible();
});

test('機能が切のときは、つないだものがなければ入口を出さず、あれば止めることだけができる', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-134@example.com');
  await page.route(API, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as object;
    return route.fulfill({ response, json: { ...body, creatable: closed ? false : true } });
  });
  let closed = true;
  const listed = page.waitForResponse(API);
  await page.getByRole('link', { name: '設定' }).click();
  await listed;
  await expect(page.getByRole('link', { name: /ログインと鍵/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /AI のエージェント/ })).toHaveCount(0);

  closed = false;
  await page.goto('/');
  await expect(heading(page, HOME)).toBeVisible();
  await openAgents(page);
  await connect(page, recoveryKey);
  await press(page, '貼り付けました');
  await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
  closed = true;
  await page.goto('/settings/agents/new');
  await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
  await expect(page.getByRole('button', { name: 'エージェントをつなぐ' })).toHaveCount(0);
  await press(page, 'つなぐのをやめる');
  await page.getByRole('button', { name: 'やめる', exact: true }).click();
  await expect(page.getByText('つないでいるエージェントは、ありません')).toBeVisible();
});

test('はじめて送って返事を待つ間に閉じようとしたら、確かめる', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-135@example.com');
  await openAgents(page);
  const { promise: held, resolve: release } = Promise.withResolvers<undefined>();
  await page.route(API, async (route) => {
    if (route.request().method() === 'POST') await held;
    return route.fallback();
  });
  const sent = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/api/agent/tokens'),
  );
  await connect(page, recoveryKey);
  await sent;
  const asked = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  release(undefined);
  await expect(page.getByLabel('接続用の文字列')).toHaveValue(/^trs_/);
});

test('画面で登録した製品を、エージェントが読む。やめると読めない', async ({ page, request }) => {
  const { recoveryKey } = await signUp(page, 'e2e-140@example.com');
  await add(page, { 製品の名前: '架空の加湿器', 型番: 'KK-100' });
  await tab(page, '設定').click();
  await page.getByRole('link', { name: /AI のエージェント/ }).click();
  await connect(page, recoveryKey);
  const url = await page.getByLabel('接続先').inputValue();
  const token = await tokenOf(page);
  await press(page, '貼り付けました');
  const find = () =>
    request.post(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json, text/event-stream',
      },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'find_products', arguments: { query: 'kk100' } },
      },
    });

  const found = await find();
  expect(found.status()).toBe(200);
  expect(await found.text()).toContain('架空の加湿器');

  await page.reload();
  const card = page.getByRole('listitem').filter({ hasText: NAME });
  await expect(card).not.toContainText('最後に使った日：まだありません');
  await press(page, 'つなぐのをやめる');
  await page.getByRole('button', { name: 'やめる', exact: true }).click();
  await expect(page.getByText('つないでいるエージェントは、ありません')).toBeVisible();
  expect((await find()).status()).toBe(401);
});
