// 資産を見せる範囲の画面を壊しにいく。前の Worker と、古くなった一覧 (docs/stage-4.md の「資産を見せる範囲」)
import { expect, type Page, test } from '@playwright/test';
import { AGENT, connectAgent } from './support/agents.ts';
import { heading, press, signUp } from './support/identity.ts';

const LIST = /\/api\/agent\/tokens(\?[^/]*)?$/;
const card = (page: Page) => page.getByRole('listitem').filter({ hasText: AGENT });

test('前の Worker の一覧 (assetScope がない) でも壊れず、つなぐのを断られても画面が残る', async ({
  page,
  request,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-432@example.com');
  await connectAgent(page, request, recoveryKey);
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.route(LIST, async (route) => {
    if (route.request().method() === 'POST') {
      // 前の Worker は、知らない項目のある要求を断る。いまの Worker にも同じに断らせる
      const sent = route.request().postDataJSON() as Record<string, unknown>;
      expect(sent.assetScope).toBe('none');
      await route.continue({ postData: JSON.stringify({ ...sent, unknownToOld: true }) });
      return;
    }
    const response = await route.fetch();
    const body = (await response.json()) as { tokens: Record<string, unknown>[] };
    const tokens = body.tokens.map(({ assetScope, ...old }) => {
      expect(assetScope).toBe('none');
      return old;
    });
    await route.fulfill({ response, json: { ...body, tokens } });
  });
  await page.goto('/settings/agents');
  await expect(card(page)).toContainText('できること：');
  await expect(card(page)).not.toContainText('資産：');
  await expect(card(page).getByRole('button', { name: /資産を見せる範囲/ })).toHaveCount(0);

  await press(page, 'エージェントをつなぐ');
  await page.getByLabel('名前').fill('架空の株の係');
  await press(page, '接続用の文字列を作る');
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  const refused = page.waitForResponse(
    (response) => LIST.test(response.url()) && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '開く', exact: true }).click();
  expect((await refused).status()).toBe(400);
  // つながったことにせず、接続用の文字列を出さない
  await expect(page.getByText(/つなげませんでした/)).toBeVisible();
  await expect(page.getByLabel('接続用の文字列')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('一覧が古いまま狭いほうを選んでも、証しなしでは広がらない', async ({ page, request }) => {
  const { recoveryKey } = await signUp(page, 'e2e-434@example.com');
  await connectAgent(page, request, recoveryKey);
  const listed = await page.request.get('/api/agent/tokens');
  const [token] = ((await listed.json()) as { tokens: { id: string }[] }).tokens;
  const scopeNow = async () => {
    const response = await page.request.get('/api/agent/tokens');
    return ((await response.json()) as { tokens: { assetScope: string }[] }).tokens[0]?.assetScope;
  };
  // 画面には「全部」と出ているが、ほかの端末で「見せない」に狭めてある
  await page.route(LIST, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { tokens: object[] };
    const tokens = body.tokens.map((each) => ({ ...each, assetScope: 'all' }));
    await route.fulfill({ response, json: { ...body, tokens } });
  });
  await page.goto('/settings/agents');
  await expect(card(page)).toContainText('資産：全部');
  await page.unroute(LIST);
  expect(await scopeNow()).toBe('none');

  await press(page, `${AGENT}に資産を見せる範囲を選ぶ`);
  await page.getByRole('radio', { name: '値段の更新だけ', exact: true }).check();
  const answer = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/agent/tokens/${String(token?.id)}`) &&
      response.request().method() === 'PUT',
  );
  await press(page, '決める');
  expect((await answer).status()).toBe(403);
  expect(await scopeNow()).toBe('none');
  // 読み直したので、もう一度押すと、鍵を開いて広げる
  await expect(card(page).getByText('広げるときは、鍵を開いて確かめます。')).toBeVisible();
  await press(page, '決める');
  await expect(heading(page, '先に、鍵を開いてください')).toBeVisible();
});
