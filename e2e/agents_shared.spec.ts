// 共有の保管庫を、許した人のエージェントに使わせる。名前は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { AGENT, connectAgent } from './support/agents.ts';
import {
  admit,
  finish,
  found,
  HOME,
  look,
  member,
  openKeys,
  openVault,
  person,
  vaultRow,
} from './support/household.ts';
import { press } from './support/identity.ts';
import { row, tab, title } from './support/library.ts';

const ACCESS = 'この保管庫を、エージェントに使わせる';
const PEOPLE = '種類「人」も、エージェントに見せる';
const MEMBER = 'エージェントに使わせてよい';
const toggle = (page: Page, name: string) => page.getByRole('switch', { name });

test.beforeEach(() => {
  // 2 人の登録と、鍵の計算を何度か挟む
  test.setTimeout(180_000);
});

test('オーナーが許した人のエージェントだけが、共有の保管庫を使える。止めるとすぐに使えない', async ({
  browser,
  request,
}) => {
  const aoi = await person(browser, 'e2e-301@example.com');
  const sora = await person(browser, 'e2e-302@example.com');
  await found(aoi);
  await admit(aoi, sora, 'そら');

  // 許される前でも、選んでつなげる
  await sora.page.goto('/settings');
  await sora.page.getByRole('link', { name: /AI のエージェント/ }).click();
  await press(sora.page, 'エージェントをつなぐ');
  await expect(sora.page.getByRole('checkbox', { name: '自分' })).toBeDisabled();
  await expect(sora.page.getByRole('checkbox', { name: HOME })).not.toBeChecked();
  await expect(sora.page.getByText('いまは許されていません')).toBeVisible();
  await look(sora.page, '01-choose-vaults');
  await sora.page.goto('/');
  const { call } = await connectAgent(sora.page, request, sora.recoveryKey, { shared: [HOME] });
  const vaults = async () => {
    const text = await call('list_vaults', {});
    return (
      JSON.parse(text.slice(text.indexOf('\n') + 1)) as {
        vaults: { id: string; shared: boolean }[];
      }
    ).vaults;
  };
  expect((await vaults()).map(({ shared }) => shared)).toEqual([false]);

  await openVault(aoi);
  await expect(member(aoi.page, 'そら')).toContainText('編集できる・エージェント不可');
  await expect(toggle(aoi.page, ACCESS)).not.toBeChecked();
  await look(aoi.page, '02-owner-off');
  await toggle(aoi.page, ACCESS).click();
  await openKeys(aoi);
  await expect(aoi.page.getByText('エージェントの設定を変えました')).toBeVisible();
  await expect(toggle(aoi.page, ACCESS)).toBeChecked();
  await expect(toggle(aoi.page, PEOPLE)).not.toBeChecked();
  expect(await vaults()).toHaveLength(1);

  await member(aoi.page, 'そら').click();
  await expect(toggle(aoi.page, MEMBER)).not.toBeChecked();
  await look(aoi.page, '03-member');
  await toggle(aoi.page, MEMBER).click();
  await openKeys(aoi);
  await expect(member(aoi.page, 'そら')).toContainText('編集できる・エージェント可');
  await look(aoi.page, '04-owner-on');

  const vault = (await vaults()).find(({ shared }) => shared)?.id;
  expect(vault).toBeDefined();
  expect(await call('add_product', { vault, name: '架空の炊飯器' })).toContain('"added":true');
  await openVault(aoi);
  await expect(
    aoi.page.getByText(`そらさんのエージェント「${AGENT}」が、「架空の炊飯器」を足しました`),
  ).toBeVisible();
  await look(aoi.page, '05-notice');
  await aoi.page.goto('/');
  await tab(aoi.page, '一覧').click();
  await expect(row(aoi.page, '架空の炊飯器')).toBeVisible();

  await openVault(sora);
  await expect(toggle(sora.page, ACCESS)).toHaveCount(0);
  await expect(sora.page.getByText('いまは、許しています。')).toBeVisible();
  await look(sora.page, '06-member-view');
  await sora.page.goto('/settings');
  await sora.page.getByRole('link', { name: /AI のエージェント/ }).click();
  await expect(sora.page.getByText(`使う保管庫：自分、${HOME}`)).toBeVisible();
  await look(sora.page, '07-agents');

  // 止めるときは、鍵を聞かれない
  await openVault(aoi);
  await toggle(aoi.page, ACCESS).click();
  await expect(toggle(aoi.page, ACCESS)).not.toBeChecked();
  expect(await call('find_products', { vault, query: '炊飯器' })).toContain('vault_unavailable');
  expect(await vaults()).toHaveLength(1);
  await finish([aoi, sora]);
});

test('自分だけの保管庫も、設定で止められる。参加する前に、説明が出る', async ({
  browser,
  request,
}) => {
  const aoi = await person(browser, 'e2e-303@example.com');
  const umi = await person(browser, 'e2e-304@example.com');
  const { page } = aoi;
  const { call } = await connectAgent(page, request, aoi.recoveryKey);
  expect(await call('find_products', { query: '' })).not.toContain('vault_unavailable');
  await page.goto('/settings');
  await vaultRow(page, '自分').click();
  await expect(toggle(page, ACCESS)).toBeChecked();
  await toggle(page, PEOPLE).click();
  await openKeys(aoi);
  await expect(title(page, '自分の保管庫')).toBeVisible();
  await expect(toggle(page, PEOPLE)).toBeChecked();
  await look(page, '08-personal');
  await toggle(page, ACCESS).click();
  await expect(toggle(page, ACCESS)).not.toBeChecked();
  expect(await call('find_products', { query: '' })).toContain('vault_unavailable');

  await found(aoi);
  await press(page, '人を招く');
  await press(page, 'リンクを作る');
  await openKeys(aoi);
  const link = await page.getByLabel('招待のリンク', { exact: true }).inputValue();
  await umi.page.goto(link);
  await expect(
    umi.page.getByText(/オーナーがエージェントを許すと、.*いまは、許していません。/),
  ).toBeVisible();
  await look(umi.page, '09-join');
  await finish([aoi, umi]);
});
