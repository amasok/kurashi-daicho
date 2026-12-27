// 公式サイトの URL と、その画像を製品の写真にすること。製品もサイトも架空のもの。
// 外の URL は見に行かない。サーバーが取ってくるところは、apps/worker/test/site-images.test.ts で確かめる
import { expect, type Page, test } from '@playwright/test';
import { putFoundManual } from './support/found-manual.ts';
import { fits, signUp } from './support/identity.ts';
import { add, button, pressReady, row, sent } from './support/library.ts';
import { colorsAt, draw, near, pick } from './support/photos.ts';

test.beforeEach(() => {
  test.setTimeout(120_000);
});

const FIND = '**/api/library/site-images';
const FETCH = '**/api/library/site-images/fetch';
const SITE = 'https://www.example.com/products/kt-1/';
const RED = [255, 0, 0];
const BLUE = [0, 0, 255];

const plain = (page: Page, color: string, type = 'image/png') =>
  draw(page, { width: 1200, height: 800, type, areas: [{ color, box: [0, 0, 1200, 800] }] });
const refuse = (page: Page, path: string, reason: string) =>
  page.route(path, (route) =>
    route.fulfill({ status: 422, json: { error: 'image_refused', reason, retryable: false } }),
  );
/** 公式サイトの代わり。頼まれた画像の URL を返す */
async function serve(page: Page, images: Record<string, Buffer>): Promise<string[]> {
  const asked: string[] = [];
  await page.route(FIND, (route) => route.fulfill({ json: { images: Object.keys(images) } }));
  await page.route(FETCH, (route) => {
    const { url } = route.request().postDataJSON() as { url: string };
    asked.push(url);
    return route.fulfill({
      status: 200,
      contentType: 'application/octet-stream',
      body: images[url] ?? Buffer.from(''),
    });
  });
  return asked;
}
const middle = async (page: Page) => (await colorsAt(page, '製品の写真', [[0.5, 0.5]])).colors[0];

test('公式サイトを入れ、候補から選んで写真にする。選ぶまでは、いまの写真を替えない', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-188@example.com');
  await add(page, { 製品の名前: '架空のケトル' });
  await expect(page.getByText('公式サイト', { exact: true })).toHaveCount(0);

  // 間違いは、隠れている欄を開いて伝える
  await button(page, '編集').click();
  await button(page, 'くわしく入れる').click();
  const field = page.getByLabel('公式サイト');
  await field.fill('http://www.example.com/');
  await button(page, 'くわしく入れる').click();
  await pressReady(page, '保存する');
  await expect(page.getByText('「https://」で始まる URL を貼ってください。')).toBeVisible();
  await expect(field).toBeFocused();
  await field.fill(SITE);
  await expect(page.locator('.problem')).toHaveCount(0);
  await pressReady(page, '保存する');
  const link = page.getByRole('link', { name: /www\.example\.com/ });
  await expect(link).toHaveAttribute('href', SITE);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  // 取れなければ理由を出し、同じ画面で撮るか選べる
  await page.getByRole('link', { name: /製品の写真を付ける/ }).click();
  await refuse(page, FIND, 'no_image');
  const get = button(page, '公式サイトの画像を取ってくる');
  await get.click();
  await expect(page.getByText('使える画像がありませんでした。写真を撮るか、')).toBeVisible();
  await pick(page, await plain(page, '#00ff00'));
  await expect(page.getByRole('img', { name: '製品の写真' })).toBeVisible();
  await pressReady(page, 'この写真を使う');
  await expect(button(page, '編集')).toBeVisible();
  near(await middle(page), [0, 255, 0]);
  await sent(page);

  // いまの写真があれば、入れ替わると知らせる
  await page.unroute(FIND);
  const [first, second] = ['a', 'b'].map((name) => `https://www.example.com/${name}.png`);
  const asked = await serve(page, {
    [first ?? '']: await plain(page, '#ff0000'),
    [second ?? '']: await plain(page, '#0000ff', 'image/webp'),
  });
  await page.getByRole('link', { name: /製品の写真を替える/ }).click();
  await get.click();
  await expect(page.getByText('公式サイトの画像 1 / 2')).toBeVisible();
  near(await middle(page), RED);
  await expect(page.getByText('いまの写真と入れ替わります。')).toBeVisible();
  await button(page, 'ほかの候補を見る').click();
  await expect(page.getByText('公式サイトの画像 2 / 2')).toBeVisible();
  near(await middle(page), BLUE);
  await button(page, 'ほかの候補を見る').click();
  await expect(page.getByText('公式サイトの画像 1 / 2')).toBeVisible();
  // 1 度取ったものは、取り直さない
  expect(asked).toEqual([first, second]);
  await page.setViewportSize({ width: 320, height: 640 });
  await fits(page);
  await page.setViewportSize({ width: 390, height: 844 });

  // やめれば、前の写真のまま
  await button(page, '戻る').click();
  await button(page, '捨てて戻る').click();
  near(await middle(page), [0, 255, 0]);

  await page.getByRole('link', { name: /製品の写真を替える/ }).click();
  await get.click();
  await expect(page.getByText('公式サイトの画像 1 / 2')).toBeVisible();
  await button(page, '製品の写真 を切り抜く、隠す').click();
  await pressReady(page, 'この写真を使う');
  await expect(page.getByText('公式サイトの画像 1 / 2')).toBeVisible();
  await pressReady(page, 'この写真を使う');
  await expect(button(page, '編集')).toBeVisible();
  await expect.poll(async () => (await middle(page))?.[0]).toBeGreaterThan(200);
  near(await middle(page), RED);
  await sent(page);
});

test('エージェントが公式サイトを渡した製品は、開くと写真が付く', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey } = await signUp(page, 'e2e-189@example.com');
  const siteUrl = `https://${'long-sub-domain-name.'.repeat(5)}example.com/kt-1/`;
  const asked = await serve(page, {
    'https://www.example.com/a.png': await plain(page, '#0000ff'),
  });
  await putFoundManual(page, recoveryKey, { name: '架空のケトル', siteUrl });
  await page.reload();
  await expect(page.locator('.items .photo img')).toBeVisible({ timeout: 20_000 });
  await sent(page);
  await row(page, '架空のケトル').click();
  near(await middle(page), BLUE);
  await expect(page.getByRole('link', { name: /long-sub-domain-name/ })).toBeVisible();
  await fits(page);
  // もう一度開いても、取りに行かない
  await page.reload();
  await expect(page.getByRole('img', { name: '製品の写真' })).toBeVisible();
  expect(asked).toHaveLength(1);
});
