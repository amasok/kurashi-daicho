// 資産を見せる範囲を、エージェントごとに選ぶ (docs/stage-4.md の「資産を見せる範囲」)
import { expect, type Page, test } from '@playwright/test';
import { AGENT, connectAgent } from './support/agents.ts';
import { fits, heading, press, signUp } from './support/identity.ts';

const OLD = '資産は見えないようにしました。使うなら、見せる範囲を選んでください。';
/** 一覧は、問い合わせの文字列が付くことがある */
const LIST = /\/api\/agent\/tokens(\?[^/]*)?$/;
const card = (page: Page) => page.getByRole('listitem').filter({ hasText: AGENT });

async function unlock(page: Page, recoveryKey: string) {
  await expect(heading(page, '先に、鍵を開いてください')).toBeVisible();
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
}

async function choose(page: Page, scope: string) {
  await press(page, `${AGENT}に資産を見せる範囲を選ぶ`);
  await page.getByRole('radio', { name: scope, exact: true }).check();
  await press(page, '決める');
}

test('はじめは見せず、鍵を開いて広げ、押すだけで狭める', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey } = await signUp(page, 'e2e-430@example.com');
  const { call } = await connectAgent(page, request, recoveryKey);
  const isRefused = async () => (await call('list_stale_assets', {})).includes('許していません');
  expect(await isRefused()).toBe(true);
  await page.goto('/settings/agents');
  await expect(card(page)).toContainText('資産：見せない');
  // つなぐ画面で選んであるので、選び直しは勧めない
  await expect(card(page)).not.toContainText(OLD);

  await choose(page, '値段の更新だけ');
  await expect(
    page.getByText('数・買値・持ち主・口座と、現金・預金と MMF は見せません。心当たりが'),
  ).toBeVisible();
  await fits(page);
  await unlock(page, recoveryKey);
  await expect(card(page)).toContainText('資産：値段の更新だけ');
  expect(await isRefused()).toBe(false);

  await press(page, `${AGENT}に資産を見せる範囲を選ぶ`);
  await expect(page.getByRole('radio', { name: '値段の更新だけ' })).toBeFocused();
  await fits(page);
  await card(page).getByRole('button', { name: '戻る' }).click();
  await choose(page, '見せない');
  await expect(card(page)).toContainText('資産：見せない');
  expect(await isRefused()).toBe(true);
});

test('つなぐときに選べる。前からのものには選び直しを勧め、「見せない」を選ぶと消える', async ({
  page,
  request,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-431@example.com');
  // 前の画面と同じに、範囲を送らない
  await page.route('**/api/agent/tokens', async (route) => {
    const { assetScope, ...old } = route.request().postDataJSON() as Record<string, unknown>;
    expect(assetScope).toBe('none');
    await route.continue({ postData: JSON.stringify(old) });
  });
  await connectAgent(page, request, recoveryKey);
  await page.goto('/settings/agents');
  await expect(card(page)).toContainText(OLD);
  await press(page, `${AGENT}に資産を見せる範囲を選ぶ`);
  await expect(page.getByRole('radio', { name: '見せない' })).toBeChecked();
  await press(page, '決める');
  // 選ぶ欄が閉じるのは、サーバーに残ってから
  await expect(card(page)).toContainText('資産：見せない');
  await expect(card(page)).not.toContainText(OLD);
  await page.reload();
  await expect(card(page)).toContainText('資産：見せない');
  await expect(card(page)).not.toContainText(OLD);

  await page.unroute('**/api/agent/tokens');
  await press(page, 'エージェントをつなぐ');
  await expect(page.getByRole('radio', { name: '見せない' })).toBeChecked();
  await page.getByLabel('名前').fill('架空の株の係');
  await page.getByRole('radio', { name: '全部', exact: true }).check();
  await press(page, '接続用の文字列を作る');
  await unlock(page, recoveryKey);
  await press(page, '貼り付けました');
  await expect(page.getByRole('listitem').filter({ hasText: '架空の株の係' })).toContainText(
    '資産：全部',
  );
});

test('ほかの端末で広げてあって一覧が古くても、「見せない」を選べば狭まる', async ({
  page,
  request,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-433@example.com');
  const { call } = await connectAgent(page, request, recoveryKey);
  await page.goto('/settings/agents');
  await choose(page, '全部');
  await unlock(page, recoveryKey);
  await expect(card(page)).toContainText('資産：全部');
  // 広げる前の一覧を見せる
  await page.route(LIST, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { tokens: object[] };
    const tokens = body.tokens.map((token) => ({ ...token, assetScope: 'none' }));
    await route.fulfill({ response, json: { ...body, tokens } });
  });
  await page.reload();
  await expect(card(page)).toContainText('資産：見せない');
  await page.unroute(LIST);
  await press(page, `${AGENT}に資産を見せる範囲を選ぶ`);
  await press(page, '決める');
  await expect(card(page)).toContainText('資産：見せない');
  expect(await call('list_stale_assets', {})).toContain('許していません');
});
