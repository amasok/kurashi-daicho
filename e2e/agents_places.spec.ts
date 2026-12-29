// エージェントの使える国と、使った記録 (docs/stage-4.md の「使える国と、使った記録」)。
// 動かす機械によって国が違うので、国の名前は、画面に出たものを使う
import { expect, type Page, test } from '@playwright/test';
import { AGENT, connectAgent } from './support/agents.ts';
import { fits, heading, press, signUp } from './support/identity.ts';
import { add } from './support/library.ts';

const AWAY =
  'いつもと違う国から使われたので止めました。心当たりがあれば、持ち主がアプリの設定で許可してください。';
const card = (page: Page) => page.getByRole('listitem').filter({ hasText: AGENT });
const section = (page: Page, name: string) =>
  page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) });

async function openPlaces(page: Page) {
  await page.goto('/settings/agents');
  await fits(page);
  await press(page, `${AGENT}の使った記録と国を見る`);
  await expect(heading(page, '使った記録と国')).toBeVisible();
}

async function unlock(page: Page, recoveryKey: string) {
  await expect(heading(page, '先に、鍵を開いてください')).toBeVisible();
  await fits(page);
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
}

/** サーバーの答えの、使える国と記録だけを差し替える */
async function show(page: Page, places: object, uses: object[] = []) {
  await page.route('**/api/agent/tokens?**', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { tokens: object[] };
    const tokens = body.tokens.map((token) => ({ ...token, places }));
    return route.fulfill({ response, json: { ...body, tokens } });
  });
  await page.route('**/api/agent/tokens/*/uses', (route) => route.fulfill({ json: { uses } }));
}

test('はじめて使った国だけで使える。外すと止まり、鍵を開いて許すと、また使える', async ({
  page,
  request,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey } = await signUp(page, 'e2e-127@example.com');
  await add(page, { 製品の名前: '架空の加湿器' });
  const { call } = await connectAgent(page, request, recoveryKey);
  await page.goto('/settings/agents');
  await expect(card(page)).toContainText('使える国：はじめて使った国を覚えます');
  await openPlaces(page);
  await expect(section(page, '使える国')).toContainText('まだ覚えていません');
  await expect(section(page, '使った記録')).toContainText('まだありません');

  expect(await call('find_products', {})).toContain('架空の加湿器');
  await page.reload();
  const uses = section(page, '使った記録');
  await expect(uses).toContainText('読む 1 回');
  await expect(uses).toContainText('はじめて');
  const remove = section(page, '使える国').getByRole('button', { name: /を外す$/ });
  const country = (await remove.getAttribute('aria-label'))?.replace('を外す', '') ?? '';
  await fits(page);

  await remove.click();
  await expect(section(page, '使える国')).toContainText('どの国からも使えません');
  expect(await call('find_products', {})).toBe(AWAY);
  await openPlaces(page);
  await expect(section(page, '使える国')).toContainText('止めた国');
  await page.getByRole('button', { name: '戻る' }).click();
  await expect(card(page)).toContainText(
    `いつもと違う国（${country}）から使われたので、止めました`,
  );
  await openPlaces(page);
  await press(page, `${country}からも使えるようにする`);
  await unlock(page, recoveryKey);
  await expect(remove).toBeVisible();
  await expect(section(page, '使える国')).not.toContainText('止めた国');
  expect(await call('find_products', {})).toContain('架空の加湿器');

  await press(page, 'どの国からでも使えるようにする');
  await unlock(page, recoveryKey);
  await expect(section(page, '使える国')).toContainText(`覚えているいつもの国：${country}`);
  await press(page, 'いつもの国だけに戻す');
  await expect(remove).toBeVisible();

  await context.setOffline(true);
  await expect(remove).toHaveAttribute('aria-disabled', 'true');
});

test('国が分からないものと Tor は、国としては許せない。3 つあれば、外すように伝える', async ({
  page,
  request,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-128@example.com');
  await connectAgent(page, request, recoveryKey);
  const at = Date.UTC(2026, 11, 29, 20, 5);
  const blocked = [
    { country: 'T1', at },
    { country: 'XX', at: at - 1 },
    { country: 'FR', at: at - 2 },
  ];
  const use = { day: '2026-12-30', reads: 0, writes: 0, deletes: 0, lastAt: at };
  await show(page, { anywhere: false, countries: ['JP'], blocked }, [
    { ...use, writes: 2, place: { country: 'JP', asn: 0, network: '', isNew: false } },
    { ...use, deletes: 1, place: null },
  ]);
  await openPlaces(page);
  await expect(page.getByRole('button', { name: /からも使えるようにする/ })).toHaveCount(1);
  await expect(section(page, '使える国')).toContainText('12月30日 5:05');
  const uses = section(page, '使った記録');
  await expect(uses).toContainText('足す・直す 2 回・最後は 5:05');
  await expect(uses).toContainText('分からないネットワーク');
  await expect(uses).toContainText('そのほか');
  await expect(uses).not.toContainText('はじめて');

  await show(page, { anywhere: false, countries: ['JP', 'US', 'DE'], blocked });
  await page.reload();
  await expect(section(page, '使える国')).toContainText('いつもの国は 3 つまでです');
  await expect(page.getByRole('button', { name: /からも使えるようにする/ })).toHaveCount(0);
});
