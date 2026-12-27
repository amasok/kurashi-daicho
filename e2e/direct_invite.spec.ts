// 前に確かめた人を、名前で招く (docs/stage-5.md の「名前で招く」)。名前と製品は架空のもの
import { expect, test } from '@playwright/test';
import {
  admit,
  finish,
  found,
  look,
  member,
  openKeys,
  openVault,
  person,
  vaultRow,
} from './support/household.ts';
import { press } from './support/identity.ts';
import { button, title } from './support/library.ts';

const CAMP = 'キャンプ';

test('リンクで確かめた人を、次の保管庫には名前で招く。取り消せて、受けるとすぐ入る', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-241@example.com');
  const sora = await person(browser, 'e2e-242@example.com');
  await found(aoi);
  await admit(aoi, sora, 'そら');
  // 参加した人は、次に鍵を開いたときに、招いた人を覚える
  await found(sora, 'つり', 'そら');
  await found(aoi, CAMP);

  await press(aoi.page, '人を招く');
  await expect(aoi.page.getByRole('radio', { name: 'そら' })).toBeChecked();
  await expect(aoi.page.getByRole('radio', { name: '見るだけ' })).toBeChecked();
  await look(aoi.page, '30-invite-by-name');
  await aoi.page.getByRole('radio', { name: '新しい人' }).check();
  await expect(button(aoi.page, 'リンクを作る')).toBeVisible();
  await look(aoi.page, '31-invite-new-person');
  await aoi.page.getByRole('radio', { name: 'そら' }).check();
  await button(aoi.page, '招く').click();
  await openKeys(aoi);
  await expect(aoi.page.getByText('そらさんを招きました。')).toBeVisible();
  await expect(member(aoi.page, 'そら')).toContainText('招待中。本人が受けると見えます');
  await look(aoi.page, '32-invited');

  // 取り消す
  await member(aoi.page, 'そら').click();
  await press(aoi.page, '招待を取り消す');
  await expect(
    aoi.page.getByText('まちがえた人を招いたときは、鍵も入れ替えてください。'),
  ).toBeVisible();
  await look(aoi.page, '33-uninvite');
  await press(aoi.page, '取り消して、鍵を入れ替える');
  // 取り消した直後の保管庫の画面にも、同じ名前のボタンがある
  await expect(title(aoi.page, '鍵を入れ替える')).toBeVisible();
  await button(aoi.page, '鍵を入れ替える').click();
  await openKeys(aoi);
  await expect(aoi.page.getByText('鍵を新しくしました。')).toBeVisible();
  await expect(member(aoi.page, 'そら')).toHaveCount(0);

  // 招き直す
  await press(aoi.page, '人を招く');
  await button(aoi.page, '招く').click();
  await openKeys(aoi);
  await expect(aoi.page.getByText('そらさんを招きました。')).toBeVisible();

  await sora.page.goto('/');
  await expect(sora.page.getByText('招待が届いています')).toBeVisible();
  await look(sora.page, '34-bar-received');
  await sora.page.goto('/settings');
  await expect(vaultRow(sora.page, '招待が届いています')).toBeVisible();
  await look(sora.page, '35-settings-received');
  await vaultRow(sora.page, '招待が届いています').click();
  await expect(title(sora.page, '届いた招待')).toBeVisible();
  await look(sora.page, '36-received');
  await press(sora.page, '招待を開く');
  await openKeys(sora);
  await expect(sora.page.getByText(CAMP)).toBeVisible();
  await expect(sora.page.getByText('あおい')).toBeVisible();
  await expect(sora.page.getByLabel('あなたの名前')).toHaveValue('そら');
  await look(sora.page, '37-opened');
  await button(sora.page, '受ける').click();
  await expect(title(sora.page, `${CAMP}の保管庫`)).toBeVisible();
  await expect(sora.page.getByText('オーナーが確かめていません')).toHaveCount(0);
  await look(sora.page, '38-accepted');

  await openVault(aoi, CAMP);
  await expect(member(aoi.page, 'そら')).toContainText('見るだけ');
  await expect(aoi.page.getByText('そらさんが参加しました')).toBeVisible();
  await expect(aoi.page.getByText('オーナーが確かめていません')).toHaveCount(0);
  await look(aoi.page, '39-owner-after');
  await finish([aoi, sora]);
});

test('サーバーが混ぜた人には「オーナーが確かめていません」と出て、断った招待は消える', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-243@example.com');
  const sora = await person(browser, 'e2e-244@example.com');
  await found(aoi);
  await admit(aoi, sora, 'そら');
  await found(sora, 'つり', 'そら');
  await found(aoi, CAMP);
  await press(aoi.page, '人を招く');
  await button(aoi.page, '招く').click();
  await openKeys(aoi);
  await expect(aoi.page.getByText('そらさんを招きました。')).toBeVisible();

  await sora.page.goto('/settings');
  await vaultRow(sora.page, '招待が届いています').click();
  await press(sora.page, '断る');
  await look(sora.page, '40-decline');
  await button(sora.page, '断る').click();
  await expect(vaultRow(sora.page, 'つり')).toBeVisible();
  await expect(vaultRow(sora.page, '招待が届いています')).toHaveCount(0);
  await openVault(aoi, CAMP);
  await expect(member(aoi.page, 'そら')).toHaveCount(0);

  await sora.page.route('**/api/shared', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const json = (await response.json()) as { households: { members: object[] }[] };
    const households = json.households.map(({ members, ...household }) => ({
      ...household,
      members: [...members, { ...members[0], accountId: '00000000-0000-4000-8000-000000000001' }],
    }));
    return route.fulfill({ response, json: { ...json, households } });
  });
  await openVault(sora);
  await expect(sora.page.getByText('オーナーが確かめていません')).toHaveCount(1);
  await look(sora.page, '41-unconfirmed');
  await finish([aoi, sora]);
});
