// つないだエージェントの、一時停止・再開・止まるまでの日数 (docs/stage-4.md の「一時停止」)
import { expect, type Page, test } from '@playwright/test';
import { AGENT, connectAgent } from './support/agents.ts';
import { fits, heading, press, signUp } from './support/identity.ts';
import { add } from './support/library.ts';

const API = '**/api/agent/tokens**';
const PAUSED = '持ち主が一時停止しています。アプリの設定で再開してもらってください。';
const card = (page: Page) => page.getByRole('listitem').filter({ hasText: AGENT });

async function openAgents(page: Page) {
  await page.goto('/settings/agents');
  await expect(page.getByRole('heading', { name: AGENT })).toBeVisible();
}

async function unlock(page: Page, recoveryKey: string) {
  await expect(heading(page, '先に、鍵を開いてください')).toBeVisible();
  await fits(page);
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
}

test('1 回押すと止まり、鍵を開いて再開すると、同じ文字列でまた使える', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey } = await signUp(page, 'e2e-136@example.com');
  await add(page, { 製品の名前: '架空の加湿器' });
  const { call } = await connectAgent(page, request, recoveryKey);
  await openAgents(page);
  await expect(card(page)).toContainText('使えます');
  await expect(card(page)).toContainText('14 日で一時停止');
  await fits(page);

  await press(page, `${AGENT}を一時停止する`);
  await expect(card(page)).toContainText('一時停止中');
  await expect(card(page)).not.toContainText('使おうとされました');
  expect(await call('find_products', {})).toBe(PAUSED);
  await page.reload();
  await expect(card(page)).toContainText('一時停止している間に、使おうとされました');
  await fits(page);

  await press(page, `${AGENT}を再開する`);
  await unlock(page, recoveryKey);
  await expect(card(page)).toContainText('使えます');
  await expect(card(page)).not.toContainText('使おうとされました');
  expect(await call('find_products', {})).toContain('架空の加湿器');
});

test('日数は、短くするならその場で、長くするなら鍵を開いてから変わる', async ({
  page,
  request,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey } = await signUp(page, 'e2e-137@example.com');
  await connectAgent(page, request, recoveryKey);
  await openAgents(page);
  const choose = async (label: string) => {
    await press(page, `${AGENT}が止まるまでの日数を変える`);
    await expect(page.getByLabel('使わないとき')).toBeFocused();
    await page.getByLabel('使わないとき').selectOption({ label });
    await fits(page);
    await press(page, '決める');
  };
  await choose('3 日で一時停止');
  await expect(card(page)).toContainText('使わないとき：3 日で一時停止');
  await expect(page.getByRole('button', { name: /日数を変える/ })).toBeFocused();

  await choose('自動では止めない');
  await unlock(page, recoveryKey);
  await expect(card(page)).toContainText('使わないとき：自動では止めない');
  await expect(card(page)).toContainText('日数を選ぶと、使わない間は自動で止められます');

  await context.setOffline(true);
  for (const name of [`${AGENT}を一時停止する`, `${AGENT}が止まるまでの日数を変える`]) {
    await expect(page.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
  }
});

test('使わずに止まったものと、鍵が替わったものを見分けられる。鍵が替わったものは、再開を出さない', async ({
  page,
  request,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-138@example.com');
  await connectAgent(page, request, recoveryKey);
  let rest: object = { paused: 'idle' };
  await page.route(API, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as { tokens: { rest: object }[] };
    const tokens = body.tokens.map((token) => ({ ...token, rest: { ...token.rest, ...rest } }));
    return route.fulfill({ response, json: { ...body, tokens } });
  });
  await openAgents(page);
  await expect(card(page)).toContainText('使わなかったので、一時停止中');
  await expect(page.getByRole('button', { name: `${AGENT}を再開する` })).toBeVisible();
  rest = { paused: 'person', isOutdated: true };
  await page.reload();
  await expect(card(page)).toContainText('もう使えません');
  await expect(
    page.getByRole('button', { name: /再開する|一時停止する|日数を変える/ }),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: `${AGENT}をつなぐのをやめる` })).toBeVisible();
});
