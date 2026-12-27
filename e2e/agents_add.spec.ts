// エージェントが足した製品: 印、確かめる、直す、説明書待ち、絞り込み。製品とエージェントの名前は架空のもの
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { fits, press, signUp } from './support/identity.ts';
import { add, button, fill, pressReady, row, secondDevice, sent, tab } from './support/library.ts';

test.beforeEach(() => {
  // 登録と鍵の計算を、何度か挟む
  test.setTimeout(120_000);
});

const NAME = '架空のお手伝いさん';
const NOTE = 'エージェントが入れた内容';
const note = (page: Page) => page.getByRole('region', { name: NOTE });

type Call = (name: string, input: object) => Promise<string>;

/** 画面でつなぎ、その文字列で道具を呼べるようにする */
async function connectAgent(
  page: Page,
  request: APIRequestContext,
  recoveryKey: string,
): Promise<Call> {
  await tab(page, '設定').click();
  await page.getByRole('link', { name: /AI のエージェント/ }).click();
  await press(page, 'エージェントをつなぐ');
  await page.getByLabel('名前').fill(NAME);
  await press(page, '接続用の文字列を作る');
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await button(page, '開く').click();
  const token = await page.getByLabel('接続用の文字列').inputValue();
  const url = await page.getByLabel('接続先').inputValue();
  await press(page, '貼り付けました');
  await page.goto('/');
  return async (name, input) => {
    const response = await request.post(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json, text/event-stream',
      },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: input },
      },
    });
    expect(response.status()).toBe(200);
    const { result } = (await response.json()) as { result: { content: { text: string }[] } };
    return result.content[0]?.text ?? '';
  };
}

const KETTLE = {
  name: '架空の電気ケトル',
  maker: '架空電機',
  model: 'KT-1',
  purchasedOn: '2026-12-01',
  price: 5000,
  warranties: [{ type: 'maker', months: 12 }],
};

test('エージェントが足した製品に印が付き、確かめるか、直すと消える', async ({
  browser,
  page,
  request,
}) => {
  const email = 'e2e-181@example.com';
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '架空の炊飯器' });
  const call = await connectAgent(page, request, recoveryKey);
  expect(await call('add_product', KETTLE)).toContain('"added":true');
  expect(await call('add_product', { name: '架空の加湿器' })).toContain('"added":true');
  // 送り直しても増えない
  expect(await call('add_product', KETTLE)).toContain('"similar"');

  await page.reload();
  await expect(row(page, KETTLE.name)).toHaveCount(1);
  await expect(row(page, KETTLE.name)).toContainText(`${NAME} が登録。確かめてください`);
  await fits(page);
  const narrow = page.getByRole('button', { name: /^確かめるもの/ });
  await expect(narrow).toHaveText('確かめるもの 2 件');
  await narrow.click();
  await expect(narrow).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page, '架空の炊飯器')).toHaveCount(0);

  await row(page, KETTLE.name).click();
  await expect(note(page)).toContainText(`${NAME} が登録`);
  await expect(note(page)).toContainText('製品の名前、メーカー、型番、購入日、購入価格、保証 1 つ');
  await expect(page.getByText('説明書は付いていませんでした')).toBeVisible();
  await expect(page.getByRole('link', { name: '説明書を撮る' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'PDF を選ぶ', exact: true })).toBeVisible();
  await fits(page);
  await pressReady(page, '合っています');
  await expect(note(page)).toHaveCount(0);
  await expect(page.getByText('確かめました')).toBeFocused();
  await expect(page.getByText(`${NAME} が登録`)).toBeVisible();
  await sent(page);

  // 製品から戻っても絞ったまま。もう 1 つは、直して保存する
  await tab(page, '一覧').click();
  await expect(narrow).toHaveText('確かめるもの 1 件');
  await expect(row(page, KETTLE.name)).toHaveCount(0);
  await row(page, '架空の加湿器').click();
  await pressReady(page, '編集');
  await fill(page, { 型番: 'KK-1' });
  await pressReady(page, '保存する');
  await expect(note(page)).toHaveCount(0);
  await sent(page);
  await tab(page, '一覧').click();
  await expect(narrow).toHaveCount(0);
  await expect(row(page, '架空の炊飯器')).toHaveCount(1);

  // 後から 1 つ届いても、勝手に絞り直さない
  expect(await call('add_product', { name: '架空の扇風機' })).toContain('"added":true');
  await page.context().setOffline(true);
  await expect(page.getByText('オフラインです')).toBeVisible();
  await page.context().setOffline(false);
  await expect(narrow).toHaveText('確かめるもの 1 件');
  await expect(narrow).toHaveAttribute('aria-pressed', 'false');
  await expect(row(page, '架空の炊飯器')).toHaveCount(1);
  await row(page, '架空の扇風機').click();
  await pressReady(page, '合っています');
  await sent(page);

  const phone = await browser.newContext();
  const other = await secondDevice(phone, email, code, recoveryKey);
  await expect(row(other, KETTLE.name)).toHaveCount(1);
  await expect(other.getByText('確かめてください')).toHaveCount(0);
  await phone.close();
});

test('オフラインで直した製品と、その間にエージェントが足した製品が、どちらも残る', async ({
  page,
  request,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-182@example.com');
  const call = await connectAgent(page, request, recoveryKey);
  await call('add_product', KETTLE);
  await page.reload();
  await row(page, KETTLE.name).click();
  await page.context().setOffline(true);
  await expect(page.getByText('オフラインです')).toBeVisible();
  await pressReady(page, '合っています');
  await expect(note(page)).toHaveCount(0);
  await call('add_product', { name: '架空の加湿器' });
  await page.context().setOffline(false);
  await sent(page);
  await tab(page, '一覧').click();
  await expect(row(page, '架空の加湿器')).toContainText('確かめてください');
  await expect(row(page, KETTLE.name)).not.toContainText('確かめてください');
  expect(await call('find_products', {})).toContain('KT-1');
});
