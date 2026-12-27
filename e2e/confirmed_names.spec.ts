// 名札が替わっても、確かめたときの名前で見分けられる (docs/stage-5.md の「確かめたときの名前」)。名前は架空のもの
import { expect, type Page, test } from '@playwright/test';
import {
  admit,
  finish,
  found,
  HOME,
  look,
  member,
  openVault,
  person,
  type Person,
} from './support/household.ts';
import { press } from './support/identity.ts';
import { button, title } from './support/library.ts';

async function rename(someone: Person, name: string) {
  await openVault(someone);
  await press(someone.page, '名前を変える');
  await someone.page.getByLabel('あなたの名前').fill(name);
  await button(someone.page, '保存').click();
  await expect(title(someone.page, `${HOME}の保管庫`)).toBeVisible();
}

const LIST = '**/api/shared';

/** サーバーが、はじめに参加した人を黙って一覧から消す */
async function hideFirstGuest(page: Page) {
  await page.route(LIST, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      households: { needsNewKey: boolean; members: unknown[] }[];
    };
    for (const home of body.households) {
      home.needsNewKey = true;
      home.members.splice(1, 1);
    }
    await route.fulfill({ response, json: body });
  });
}

test('名札が確かめたときと違えば、一覧・人の画面・譲る画面・入れ替える画面に並べて出す', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const aoi = await person(browser, 'e2e-326@example.com');
  const sora = await person(browser, 'e2e-327@example.com');
  const umi = await person(browser, 'e2e-328@example.com');
  await found(aoi);
  await admit(aoi, sora, 'そら');
  await admit(aoi, umi, 'うみ');
  const { page } = aoi;
  await openVault(aoi);
  await expect(page.getByText('確かめたときの名前')).toHaveCount(0);

  // ほかの人と同じ名前にすると、確かめた日時も出る
  await rename(umi, 'そら');
  await openVault(aoi);
  await expect(page.getByText(/^確かめたときの名前：うみ（.+に確かめました）$/)).toBeVisible();
  await look(page, '01-same-name');
  await rename(umi, 'みなと');
  await openVault(aoi);
  await expect(page.getByText('確かめたときの名前：うみ', { exact: true })).toBeVisible();
  await look(page, '02-renamed');
  await member(page, 'みなと').click();
  await expect(page.getByText('確かめたときの名前：うみ', { exact: true })).toBeVisible();
  await look(page, '03-member');
  await press(page, 'オーナーを譲る');
  await expect(page.getByText('確かめたときの名前：うみ', { exact: true })).toBeVisible();
  await look(page, '04-hand-over');

  await hideFirstGuest(page);
  await openVault(aoi);
  await press(page, '鍵を入れ替える');
  await expect(page.getByText('そらさんが、一覧から消えています。')).toBeVisible();
  await expect(
    page.getByRole('group', { name: /^みなと/ }).getByText('確かめたときの名前：うみ'),
  ).toBeVisible();
  await look(page, '05-rotate');
  await page.unroute(LIST);

  // 本当に抜けた人の名前にも並べる
  await openVault(umi);
  await press(umi.page, '抜ける');
  await button(umi.page, '抜ける').click();
  await expect(umi.page.getByText(`${HOME}の保管庫から抜けました。`)).toBeVisible();
  await openVault(aoi);
  await expect(page.getByText('みなとさん（確かめたときの名前：うみ）が抜けました')).toBeVisible();
  await look(page, '06-left');
  await finish([aoi, sora, umi]);
});
