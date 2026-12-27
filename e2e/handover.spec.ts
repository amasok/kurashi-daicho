// オーナーを譲る (docs/stage-5.md の「オーナーを譲る」)。名前は架空のもの
import { expect, test } from '@playwright/test';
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
} from './support/household.ts';
import { press } from './support/identity.ts';
import { button, title } from './support/library.ts';

test('頼み、引き受けてもらい、もう一度確かめると替わる。ほかの人は聞かれずに受け取る', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-321@example.com');
  const sora = await person(browser, 'e2e-322@example.com');
  const umi = await person(browser, 'e2e-323@example.com');
  await found(aoi);
  await admit(aoi, sora, 'そら');
  await admit(aoi, umi, 'うみ');

  await openVault(aoi);
  await member(aoi.page, 'そら').click();
  await look(aoi.page, '01-member');
  await press(aoi.page, 'オーナーを譲る');
  await expect(title(aoi.page, 'オーナーを譲る')).toBeVisible();
  await expect(aoi.page.getByText('あなたは「編集できる」人として残ります')).toBeVisible();
  await look(aoi.page, '02-ask');
  await aoi.page.context().setOffline(true);
  await expect(button(aoi.page, 'そらさんに頼む')).toHaveAttribute('aria-disabled', 'true');
  await expect(aoi.page.getByText('オフラインなので、保管庫のことは変えられません')).toBeVisible();
  await look(aoi.page, '03-offline');
  await aoi.page.context().setOffline(false);
  await expect(button(aoi.page, 'そらさんに頼む')).toHaveAttribute('aria-disabled', 'false');
  await press(aoi.page, 'そらさんに頼む');
  await expect(aoi.page.getByText('そらさんの返事を待っています。')).toBeVisible();
  await look(aoi.page, '04-waiting');

  await sora.page.goto('/');
  await expect(sora.page.getByText('譲り受けてほしいと頼まれています')).toBeVisible();
  await look(sora.page, '05-bar-asked');
  await openVault(sora);
  await expect(
    sora.page.getByText('あおいさんが、オーナーを譲り受けてほしいと頼んでいます。'),
  ).toBeVisible();
  await look(sora.page, '06-asked');
  await press(sora.page, '頼みを見る');
  await expect(title(sora.page, 'オーナーを譲り受ける')).toBeVisible();
  await look(sora.page, '07-take-over');
  await press(sora.page, '引き受ける');
  await openKeys(sora);
  await expect(sora.page.getByText('オーナーを引き受けました。')).toBeVisible();
  await look(sora.page, '08-taken-over');

  await aoi.page.goto('/');
  await expect(aoi.page.getByText('そらさんが、オーナーを引き受けました')).toBeVisible();
  await look(aoi.page, '09-bar-accepted');
  await openVault(aoi);
  await look(aoi.page, '10-accepted');
  await press(aoi.page, 'オーナーを替える');
  await expect(aoi.page.getByText('そらさんが引き受けました。')).toBeVisible();
  await look(aoi.page, '11-confirm');
  await press(aoi.page, 'オーナーを替える');
  await look(aoi.page, '12-open-keys');
  await openKeys(aoi);
  await expect(aoi.page.getByText('オーナーをそらさんに替えました。')).toBeVisible();
  await expect(aoi.page.getByText('オーナーが、そらさんに替わりました')).toBeVisible();
  await expect(aoi.page.getByRole('button', { name: '人を招く' })).toHaveCount(0);
  await look(aoi.page, '13-handed-over');

  await openVault(umi);
  await expect(umi.page.getByText('オーナーが、そらさんに替わりました')).toBeVisible();
  await expect(umi.page.getByText('オーナーが確かめていません')).toHaveCount(0);
  await look(umi.page, '14-other');

  // 新しいオーナーが、控えを作ってから外せる
  await sora.page.goto('/settings/withdraw');
  await expect(sora.page.getByRole('link', { name: `${HOME}の保管庫を見る` })).toBeVisible();
  await look(sora.page, '16-withdraw');
  await openVault(sora);
  await expect(member(sora.page, 'あおい')).toContainText('編集できる');
  await look(sora.page, '15-new-owner');
  await member(sora.page, 'うみ').click();
  await press(sora.page, 'この保管庫から外す');
  await sora.page
    .getByRole('group', { name: 'あおい' })
    .getByRole('radio', { name: '残す' })
    .check();
  await press(sora.page, '鍵を入れ替える');
  await openKeys(sora);
  await expect(sora.page.getByText('うみさんを外しました。')).toBeVisible();
  await openVault(aoi);
  await expect(member(aoi.page, 'うみ')).toHaveCount(0);
  await finish([aoi, sora, umi]);
});

test('断れて、「見るだけ」の人には頼めない。前のオーナーに戻ったら、確かめるまで使わない', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-324@example.com');
  const sora = await person(browser, 'e2e-325@example.com');
  await found(aoi);
  await admit(aoi, sora, 'そら');
  const ask = async () => {
    await openVault(aoi);
    await member(aoi.page, 'そら').click();
    await press(aoi.page, 'オーナーを譲る');
    await press(aoi.page, 'そらさんに頼む');
    await expect(aoi.page.getByText('そらさんの返事を待っています。')).toBeVisible();
  };
  await ask();
  await openVault(sora);
  await press(sora.page, '頼みを見る');
  await press(sora.page, '断る');
  await look(sora.page, '20-decline');
  await button(sora.page, '断る').click();
  await expect(title(sora.page, `${HOME}の保管庫`)).toBeVisible();
  await expect(sora.page.getByText('譲り受けてほしい')).toHaveCount(0);

  await openVault(aoi);
  await member(aoi.page, 'そら').click();
  await aoi.page.getByRole('radio', { name: '見るだけ' }).check();
  await press(aoi.page, '保存');
  await expect(member(aoi.page, 'そら')).toContainText('見るだけ');
  await member(aoi.page, 'そら').click();
  await press(aoi.page, 'オーナーを譲る');
  await expect(aoi.page.getByText('先に「編集できる」にしてください。')).toBeVisible();
  await expect(button(aoi.page, 'そらさんに頼む')).toHaveCount(0);
  await look(aoi.page, '21-view-only');
  await openVault(aoi);
  await member(aoi.page, 'そら').click();
  await aoi.page.getByRole('radio', { name: '編集できる' }).check();
  await press(aoi.page, '保存');
  await openKeys(aoi);
  await expect(member(aoi.page, 'そら')).toContainText('編集できる');

  await ask();
  await openVault(sora);
  await press(sora.page, '頼みを見る');
  await press(sora.page, '引き受ける');
  await openKeys(sora);
  await openVault(aoi);
  await press(aoi.page, 'オーナーを替える');
  await press(aoi.page, 'オーナーを替える');
  await openKeys(aoi);
  await expect(aoi.page.getByText('オーナーをそらさんに替えました。')).toBeVisible();
  await openVault(sora);
  await expect(member(sora.page, 'あおい')).toBeVisible();

  // サーバーを、譲る前の時点に戻した様子
  await sora.page.route('**/api/shared', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const json = (await response.json()) as { households: { members: { accountId: string }[] }[] };
    const households = json.households.map((household) => ({
      ...household,
      ...{ managerId: household.members[0]?.accountId, term: 1, versionFloor: 2000 },
    }));
    return route.fulfill({ response, json: { ...json, households } });
  });
  await openVault(sora);
  await expect(sora.page.getByText('オーナーがあおいさんに戻りました。')).toBeVisible();
  await look(sora.page, '22-owner-returned');
  await press(sora.page, 'あおいさんに確かめたので、続ける');
  await look(sora.page, '23-trust');
  await press(sora.page, '続ける');
  await expect(sora.page.getByText('オーナーがあおいさんに戻りました。')).toHaveCount(0);
  await expect(member(sora.page, 'あおい')).toHaveCount(0);
  await expect(sora.page.getByText('オーナー', { exact: true })).toBeVisible();
  await finish([aoi, sora]);
});
