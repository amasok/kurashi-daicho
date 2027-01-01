// オーナーの引き継ぎ (docs/takeover.md)。名前は架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import { ageTakeover } from './support/days.ts';
import {
  admit,
  finish,
  found,
  look,
  member,
  openKeys,
  openVault,
  person,
  type Person,
} from './support/household.ts';
import { press } from './support/identity.ts';
import { button, title } from './support/library.ts';

/** オーナーのあおいと、そらとうみ */
async function family(browser: Browser, emails: readonly [string, string, string]) {
  const [aoi, sora, umi] = [
    await person(browser, emails[0]),
    await person(browser, emails[1]),
    await person(browser, emails[2]),
  ];
  await found(aoi);
  await admit(aoi, sora, 'そら');
  await admit(aoi, umi, 'うみ');
  return { aoi, sora, umi };
}

/** あおいが、そらを選ぶ。開いたままだと、申し出を取りやめてしまうので、閉じておく */
async function choose(owner: Person, shoot = false) {
  const { page } = owner;
  const see = (name: string) => (shoot ? look(page, name) : Promise.resolve());
  await openVault(owner);
  await expect(page.getByText('あとを頼む人：選んでいません')).toBeVisible();
  await see('01-owner-none');
  await button(page, 'あとを頼む人を選ぶ').click();
  await expect(title(page, 'あとを頼む人')).toBeVisible();
  await expect(page.getByText('信頼できる人を選んでください。')).toBeVisible();
  await expect(button(page, 'この人を選ぶ')).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('radio', { name: /^そら/ }).check();
  await see('02-choose');
  await press(page, 'この人を選ぶ');
  await openKeys(owner);
  await expect(page.getByText('あとを頼む人に、そらさんを選びました。')).toBeVisible();
  await expect(page.getByText('あとを頼む人：そらさん')).toBeVisible();
  await see('03-chosen');
  await page.goto('about:blank');
}

/** いま開いている保管庫の ID */
function idOf(page: Page): string {
  const id = /\/settings\/vaults\/([^/]+)/.exec(new URL(page.url()).pathname)?.[1];
  if (!id) throw new Error('保管庫の画面ではない');
  return id;
}

/** そらが申し出る。返すのは保管庫の ID */
async function offer(sora: Person, shoot = false): Promise<string> {
  const { page } = sora;
  const see = (name: string) => (shoot ? look(page, name) : Promise.resolve());
  await openVault(sora);
  const id = idOf(page);
  await expect(
    page.getByText('オーナーのあおいさんが、あなたを、あとを頼む人に選んでいます。'),
  ).toBeVisible();
  await see('04-heir');
  await press(page, '引き継ぎを申し出る');
  await expect(title(page, 'オーナーの引き継ぎ')).toBeVisible();
  await expect(page.getByText('まだ何も替わりません')).toBeVisible();
  await see('05-offer');
  await press(page, '引き継ぎを申し出る');
  await openKeys(sora);
  await expect(page.getByText('引き継ぎを申し出ました。まだ何も替わっていません。')).toBeVisible();
  return id;
}

test('選んだ人が申し出ても、オーナーが開けば取りやめになる', async ({ browser }) => {
  test.setTimeout(240_000);
  const { aoi, sora, umi } = await family(browser, [
    'e2e-502@example.com',
    'e2e-503@example.com',
    'e2e-504@example.com',
  ]);
  await choose(aoi, true);
  const id = await offer(sora, true);
  // 日は進めず、オーナーに知らせが送れるのを待つだけ
  await ageTakeover(sora.page, id, 0);
  await openVault(sora);
  await expect(sora.page.getByText('から、オーナーになれます。')).toBeVisible();
  await look(sora.page, '06-waiting');
  await press(sora.page, 'いまの様子を見る');
  await expect(button(sora.page, 'オーナーになる')).toHaveCount(0);
  await look(sora.page, '07-waiting-screen');
  await openVault(umi);
  await expect(
    umi.page.getByText('そらさんが、オーナーの引き継ぎを申し出ています。'),
  ).toBeVisible();
  await look(umi.page, '08-other-waiting');

  await aoi.page.goto('/');
  await expect(
    aoi.page.getByText('そらさんの引き継ぎの申し出は、取りやめになりました'),
  ).toBeVisible();
  await look(aoi.page, '09-bar-cancelled');
  await openVault(aoi);
  await expect(aoi.page.getByText('あなたが開いたので取りやめになりました。')).toBeVisible();
  await look(aoi.page, '10-owner-cancelled');
  await openVault(sora);
  await press(sora.page, 'いまの様子を見る');
  await expect(sora.page.getByText('オーナーが開いたので、取りやめになりました。')).toBeVisible();
  await expect(button(sora.page, '引き継ぎを申し出る')).toHaveCount(0);
  await look(sora.page, '11-heir-cancelled');

  // 任せないなら、取り消す
  await openVault(aoi);
  await button(aoi.page, 'あとを頼む人を変える').click();
  await look(aoi.page, '12-change');
  await press(aoi.page, '選んだことを取り消す');
  await openKeys(aoi);
  await expect(aoi.page.getByText('あとを頼む人：選んでいません')).toBeVisible();
  await openVault(sora);
  await expect(sora.page.getByText('あとを頼む人')).toHaveCount(0);
  await finish([aoi, sora, umi]);
});

test('日数がたつと替われて、ほかの人は聞かれずに受け取る', async ({ browser }) => {
  test.setTimeout(240_000);
  const { aoi, sora, umi } = await family(browser, [
    'e2e-505@example.com',
    'e2e-506@example.com',
    'e2e-507@example.com',
  ]);
  await choose(aoi);
  const id = await offer(sora);
  await ageTakeover(sora.page, id, 30);
  await sora.page.goto('/');
  await expect(sora.page.getByText('みどり家の保管庫の、オーナーになれます')).toBeVisible();
  await look(sora.page, '20-bar-ready');
  await openVault(sora);
  await look(sora.page, '21-ready');
  await press(sora.page, 'オーナーになる');
  await expect(title(sora.page, 'オーナーの引き継ぎ')).toBeVisible();
  await expect(sora.page.getByText('抜けた人や、招いただけの人がいたら')).toBeVisible();
  await expect(sora.page.getByText('オーナーが確かめた名前：うみ')).toBeVisible();
  await look(sora.page, '22-take-over');
  await press(sora.page, 'オーナーになる');
  await look(sora.page, '23-open-keys');
  await openKeys(sora);
  await expect(sora.page.getByText('オーナーになりました。')).toBeVisible();
  await expect(button(sora.page, '人を招く')).toBeVisible();
  await look(sora.page, '24-new-owner');

  await openVault(umi);
  await expect(umi.page.getByText('そらさんが、オーナーを引き継ぎました')).toBeVisible();
  await expect(umi.page.getByText('オーナーが確かめていません')).toHaveCount(0);
  await look(umi.page, '25-other');
  await openVault(aoi);
  await expect(
    aoi.page.getByText('あなたは「編集できる」人として、今までどおり使えます。'),
  ).toBeVisible();
  await look(aoi.page, '26-former-owner');

  // 新しいオーナーが、控えを作ってから、前のオーナーを外せる
  await openVault(sora);
  await member(sora.page, 'あおい').click();
  await press(sora.page, 'この保管庫から外す');
  await sora.page.getByRole('group', { name: 'うみ' }).getByRole('radio', { name: '残す' }).check();
  await press(sora.page, '鍵を入れ替える');
  await openKeys(sora);
  await expect(sora.page.getByText('あおいさんを外しました。')).toBeVisible();
  await openVault(umi);
  await expect(member(umi.page, 'あおい')).toHaveCount(0);
  await finish([aoi, sora, umi]);
});
