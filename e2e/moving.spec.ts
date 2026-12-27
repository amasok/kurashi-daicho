// 記録を別の保管庫へ移す (docs/stage-5.md)。名前と製品は架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import { fits, press } from './support/identity.ts';
import {
  button,
  fill,
  openDetails,
  pressReady,
  row,
  secondDevice,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';
import { draw, openNewDocument, pick, save } from './support/photos.ts';
import { fakePush, reminderOf } from './support/push.ts';
import { create, openKeys, type Person, person } from './support/shared.ts';

const HOME = 'みどり家';
const SHARED = `${HOME}（共有）`;
const PERSONAL = '自分（あなただけ）';
const WIDTHS = [320, 390, 1200];

/** どの幅でも横にはみ出さない。MOVING_SHOTS に置き場所を渡したときだけ、写真も撮る */
async function look(page: Page, name: string) {
  const directory = process.env.MOVING_SHOTS;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

async function openVault(page: Page) {
  await page.goto('/settings');
  await page.getByRole('link', { name: new RegExp(`^${HOME} `) }).click();
  await expect(title(page, `${HOME}の保管庫`)).toBeVisible();
}

async function admit(owner: Person, guest: Person) {
  await openVault(owner.page);
  await press(owner.page, '人を招く');
  await owner.page.getByRole('radio', { name: '編集できる' }).check();
  await press(owner.page, 'リンクを作る');
  await openKeys(owner);
  const link = await owner.page.getByLabel('招待のリンク', { exact: true }).inputValue();
  await press(owner.page, '渡しました');
  await guest.page.goto(link);
  await guest.page.getByLabel('あなたの名前').fill('そら');
  await press(guest.page, '参加を申し込む');
  await openKeys(guest);
  await expect(guest.page.getByText('参加を申し込みました')).toBeVisible();
  await openVault(owner.page);
  await press(owner.page, '申し込みを見る');
  await openKeys(owner);
  await press(owner.page, '参加を認める');
  await expect(owner.page.getByText('参加を認めました')).toBeVisible();
}

async function pair(browser: Browser, emails: readonly [string, string]) {
  const [aoi, sora] = [await person(browser, emails[0]), await person(browser, emails[1])];
  await create(aoi, HOME);
  await admit(aoi, sora);
  return { aoi, sora };
}

async function list(page: Page) {
  await page.goto('/');
  await tab(page, '一覧').click();
}

async function open(page: Page, name: string) {
  await list(page);
  await row(page, name).click();
  await expect(title(page, name)).toBeVisible();
}

async function register(
  page: Page,
  fields: Record<string, string>,
  { kind = '製品', vault = PERSONAL } = {},
) {
  await list(page);
  await startNew(page, kind);
  if (Object.keys(fields).length > 1) await openDetails(page);
  await fill(page, fields);
  const choice = page.getByRole('radio', { name: vault });
  if (await choice.isVisible()) await choice.check();
  await pressReady(page, '保存する');
  await expect(title(page, fields['製品の名前'] ?? fields['名前'] ?? '')).toBeVisible();
  await sent(page);
}

const panel = (page: Page, name = '別の保管庫へ移す') => page.getByRole('form', { name });

async function moveTo(page: Page, vault: string) {
  await pressReady(page, '別の保管庫へ移す');
  await panel(page).getByRole('radio', { name: vault }).check();
  await panel(page).getByRole('button', { name: '移す', exact: true }).click();
}

async function offline(page: Page, value: boolean): Promise<void> {
  await expect(async () => {
    await page.context().setOffline(!value);
    await page.context().setOffline(value);
    await expect(page.getByText('オフラインです')).toHaveCount(value ? 1 : 0, { timeout: 1_000 });
  }).toPass();
}

async function finish(people: readonly Person[]) {
  for (const { page, errors } of people) {
    expect(errors).toEqual([]);
    await page.context().close();
  }
}

test('抜ける前に、自分が入れたものを書類ごと持っていける。元の人には知らせて、見えなくなる', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { aoi, sora } = await pair(browser, ['e2e-281@example.com', 'e2e-282@example.com']);
  await register(aoi.page, { 製品の名前: '架空の冷蔵庫' }, { vault: SHARED });
  await register(sora.page, { 製品の名前: '架空のカメラ', メモ: '旅行用' }, { vault: SHARED });
  await openNewDocument(sora.page);
  await pick(sora.page, await draw(sora.page, { width: 400, height: 300 }));
  await save(sora.page, 1);
  await sent(sora.page);
  await open(aoi.page, '架空のカメラ');

  // ほかの人が入れたものは、移せない
  await open(sora.page, '架空の冷蔵庫');
  await expect(
    sora.page.getByText('別の保管庫へ移せるのは、入れた人とオーナーだけです。'),
  ).toBeVisible();
  await expect(button(sora.page, '別の保管庫へ移す')).toHaveCount(0);
  await look(sora.page, '01-not-creator');

  await openVault(sora.page);
  await press(sora.page, '抜ける');
  await expect(sora.page.getByText('持っていくものは、先に移してください。')).toBeVisible();

  await open(sora.page, '架空のカメラ');
  await pressReady(sora.page, '別の保管庫へ移す');
  await expect(panel(sora.page).getByText(`いまは「${HOME}」に入っています。`)).toBeVisible();
  await look(sora.page, '02-panel');
  // 選び直さずに押しても、移さない
  await panel(sora.page).getByRole('button', { name: '移す', exact: true }).click();
  await expect(sora.page.getByText('いまとは違う保管庫を選んでください。')).toBeVisible();
  await panel(sora.page).getByRole('radio', { name: PERSONAL }).check();
  await expect(sora.page.getByText('この保管庫の人には見えなくなります。')).toBeVisible();
  await expect(sora.page.getByText('見られるのは、あなただけになります。')).toBeVisible();
  await look(sora.page, '03-to-personal');
  await panel(sora.page).getByRole('button', { name: '移す', exact: true }).click();
  await expect(sora.page.getByText('「自分」へ移しました。')).toBeVisible();
  await expect(title(sora.page, '架空のカメラ')).toBeVisible();
  await expect(sora.page.getByText('自分の保管庫。見られる人：あなただけ')).toBeVisible();
  await look(sora.page, '04-moved');

  // オーナーの画面では、見えなくなり、だれが何を移したかが分かる
  await expect
    .poll(async () => {
      await list(aoi.page);
      await expect(row(aoi.page, '架空の冷蔵庫')).toBeVisible();
      return row(aoi.page, '架空のカメラ').count();
    })
    .toBe(0);
  await openVault(aoi.page);
  await expect(aoi.page.getByText('そらさんが「架空のカメラ」を外へ移しました')).toBeVisible();
  await look(aoi.page, '05-event');

  await openVault(sora.page);
  await press(sora.page, '抜ける');
  await button(sora.page, '抜ける').click();
  await expect(sora.page.getByText(`${HOME}の保管庫から抜けました。`)).toBeVisible();
  await open(sora.page, '架空のカメラ');
  await expect(sora.page.getByText('旅行用')).toBeVisible();
  await sora.page
    .getByRole('link', { name: /保証書|その他|レシート|説明書/ })
    .first()
    .click();
  await expect(sora.page.locator('main img, main canvas').first()).toBeVisible();
  await list(sora.page);
  await expect(row(sora.page, '架空の冷蔵庫')).toHaveCount(0);
  await finish([aoi, sora]);
});

test('一覧で選んで、まとめて移す。知らせる日は、移した先の保管庫に入り、元には残らない', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const aoi = await person(browser, 'e2e-283@example.com');
  const { page } = aoi;
  await fakePush(page);
  await create(aoi, HOME);
  const dueOn = await page.evaluate(() =>
    new Date(Date.now() + 60 * 864e5).toLocaleDateString('sv-SE'),
  );
  await register(page, { 名前: '架空の給湯器', 次の点検の日: dueOn }, { kind: '家' });
  await page.goto('/settings');
  await page.getByRole('switch', { name: 'この端末に知らせる' }).click();
  /** 知らせる日が、サーバーにある保管庫 */
  const days = async () => {
    const response = await page.request.post('/cdn-cgi/explorer/api/d1/database/DB/raw', {
      data: { sql: "SELECT vault_id FROM reminder_days WHERE days <> '[]'" },
    });
    const { result } = (await response.json()) as {
      result: { results: { rows: string[][] } }[];
    };
    const mine = (await reminderOf(page)).vaults.map(({ id }) => id);
    return (result[0]?.results.rows ?? []).flat().filter((id) => mine.includes(id));
  };
  await expect.poll(async () => new Set(await days()).size).toBe(1);
  const [before] = await days();

  await register(page, { 製品の名前: '架空の炊飯器' });
  await register(page, { 製品の名前: '架空の掃除機' });
  await list(page);
  await pressReady(page, '選んで、別の保管庫へ移す');
  await look(page, '06-picking');
  // 閉じても終わっても、フォーカスを見失わない
  await panel(page, 'まとめて移す').getByRole('button', { name: 'やめる' }).click();
  await expect(button(page, '選んで、別の保管庫へ移す')).toBeFocused();
  await pressReady(page, '選んで、別の保管庫へ移す');
  await page.getByRole('checkbox', { name: /架空の給湯器/ }).check();
  await page.getByRole('checkbox', { name: /架空の炊飯器/ }).check();
  await panel(page, 'まとめて移す').getByRole('radio', { name: SHARED }).check();
  await expect(page.getByText(`「${HOME}」の全員が見られるようになります。`)).toBeVisible();
  await look(page, '07-picked');
  await button(page, '2 件を移す').click();
  await expect(page.getByText(`2 件を「${HOME}」へ移しました。`)).toBeFocused();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await look(page, '08-moved-all');
  await page.getByRole('button', { name: HOME, exact: true }).click();
  await expect(row(page, '架空の給湯器')).toBeVisible();
  await expect(row(page, '架空の掃除機')).toHaveCount(0);

  // 元の保管庫の日は消え、移した先の日だけになる
  await expect
    .poll(async () => {
      const found = new Set(await days());
      return found.size === 1 && !found.has(before ?? '');
    })
    .toBe(true);
  await finish([aoi]);
});

test('つながらない間の編集は、移した先の名前を確かめてから、移した先に入る', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const email = 'e2e-284@example.com';
  const aoi = await person(browser, email);
  await create(aoi, HOME);
  // 2 台目は、移した先を見られる人がいると分かっている
  const sora = await person(browser, 'e2e-285@example.com');
  await admit(aoi, sora);
  await register(aoi.page, { 製品の名前: '架空の加湿器' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const code = aoi.code;
  const away = await secondDevice(context, email, code, aoi.recoveryKey);
  await row(away, '架空の加湿器').click();
  await expect(title(away, '架空の加湿器')).toBeVisible();
  await offline(away, true);
  await pressReady(away, '編集');
  await fill(away, { メモ: '外で書いたこと' });
  await pressReady(away, '保存する');
  await expect(button(away, '編集')).toBeVisible();

  await moveTo(aoi.page, SHARED);
  await expect(aoi.page.getByText(`「${HOME}」へ移しました。`)).toBeVisible();

  await offline(away, false);
  await expect(away.getByText(`この記録は「${HOME}」へ移されました。`)).toBeVisible();
  await expect(away.getByText(`「${HOME}」の全員が見られるようになります。`)).toBeVisible();
  await look(away, '09-confirm');
  await button(away, `「${HOME}」に入れる`).click();
  await expect(away.getByText(`${HOME}の保管庫。`)).toBeVisible();
  await sent(away);
  await expect(away.getByText('外で書いたこと')).toBeVisible();
  await open(sora.page, '架空の加湿器');
  await expect(sora.page.getByText('外で書いたこと')).toBeVisible();
  await context.close();
  await finish([aoi, sora]);
});
