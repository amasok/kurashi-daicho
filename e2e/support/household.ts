// 共有の保管庫を使う人たち。名前は架空のもの
import { type Browser, expect, type Page } from '@playwright/test';
import { fits, heading, press, signUp } from './identity.ts';
import { button, title } from './library.ts';

export const HOME = 'みどり家';
const WIDTHS = [320, 390, 1200];

export interface Person {
  readonly page: Page;
  readonly recoveryKey: string;
  /** 画面で起きたエラー。つながらない間の、通信の失敗は数えない */
  readonly errors: string[];
}

export async function person(browser: Browser, email: string): Promise<Person> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const account = await signUp(page, email);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('ERR_INTERNET_DISCONNECTED')) {
      errors.push(message.text());
    }
  });
  return { page, errors, ...account };
}

/** どの幅でも横にはみ出さない。HOUSEHOLD_SHOTS に置き場所を渡したときだけ、写真も撮る */
export async function look(page: Page, name: string) {
  const directory = process.env.HOUSEHOLD_SHOTS;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

export async function openKeys({ page, recoveryKey }: Person) {
  await expect(heading(page, '先に、鍵を開いてください')).toBeVisible();
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await button(page, '開く').click();
}

export const vaultRow = (page: Page, name = HOME) =>
  page.getByRole('link', { name: new RegExp(`^${name} `) });
export const member = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp(`^${name}`) });

/** 開き直して、保管庫の画面を出す */
export async function openVault({ page }: Person, name = HOME) {
  await page.goto('/settings');
  await vaultRow(page, name).click();
  await expect(title(page, `${name}の保管庫`)).toBeVisible();
}

export async function admit(
  owner: Person,
  guest: Person,
  memberName: string,
  { name = HOME, role = '編集できる' }: { name?: string; role?: '編集できる' | '見るだけ' } = {},
) {
  await openVault(owner, name);
  await press(owner.page, '人を招く');
  await owner.page.getByRole('radio', { name: role }).check();
  await press(owner.page, 'リンクを作る');
  await openKeys(owner);
  const link = await owner.page.getByLabel('招待のリンク', { exact: true }).inputValue();
  await press(owner.page, '渡しました');
  await guest.page.goto(link);
  await guest.page.getByLabel('あなたの名前').fill(memberName);
  await press(guest.page, '参加を申し込む');
  await openKeys(guest);
  await expect(guest.page.getByText('参加を申し込みました')).toBeVisible();
  await openVault(owner, name);
  await press(owner.page, '申し込みを見る');
  await openKeys(owner);
  await press(owner.page, '参加を認める');
  await expect(owner.page.getByText('参加を認めました')).toBeVisible();
  await guest.page.goto('/settings');
  await expect(vaultRow(guest.page, name)).toContainText(role);
}

/** 保管庫を作る */
export async function found(owner: Person, name = HOME, memberName = 'あおい') {
  const { page } = owner;
  await page.goto('/settings');
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await page.getByLabel('保管庫の名前').fill(name);
  await page.getByLabel('あなたの名前').fill(memberName);
  await button(page, '作る').click();
  await openKeys(owner);
  await expect(title(page, `${name}の保管庫`)).toBeVisible();
}

export async function finish(people: readonly Person[]) {
  for (const { page, errors } of people) {
    expect(errors).toEqual([]);
    await page.context().close();
  }
}
