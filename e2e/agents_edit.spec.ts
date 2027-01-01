// エージェントが直した・消した製品: 印、重なり、「消したもの」。製品とエージェントの名前は架空のもの
import { expect, test } from '@playwright/test';
import { AGENT, connectAgent, note } from './support/agents.ts';
import { fits, signUp } from './support/identity.ts';
import {
  add,
  button,
  fill,
  openDeleted,
  pressReady,
  row,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(() => {
  // 登録と鍵の計算を、何度か挟む
  test.setTimeout(120_000);
});

const KETTLE = '架空の電気ケトル';

test('エージェントが直した項目に印が付き、確かめると消える。消したものは戻せる', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey } = await signUp(page, 'e2e-183@example.com');
  await add(page, { 製品の名前: KETTLE, 型番: 'KT-1', メーカー: '架空電機' });
  const { call, find } = await connectAgent(page, request, recoveryKey, { canDelete: true });
  const { id, version } = await find(KETTLE);
  const change = {
    ...{ id, version, model: 'KT-2', maker: null },
    warranties: [{ type: 'extended', endsOn: '2031-03-31' }],
  };
  expect(await call('update_product', change)).toContain('"updated":true');
  // 送り直しても変わらない
  expect(await call('update_product', change)).toContain('変わりなし');

  await page.reload();
  await tab(page, '一覧').click();
  await expect(row(page, KETTLE)).toContainText(`${AGENT} が直した。確かめてください`);
  await fits(page);
  await row(page, KETTLE).click();
  await expect(note(page)).toContainText(`${AGENT} が直した`);
  const changed = note(page).getByRole('listitem');
  await expect(changed).toHaveText([
    /^メーカー削除前架空電機これだけ元に戻す$/,
    /^型番前KT-1いまKT-2これだけ元に戻す$/,
    /^保証追加いま/,
  ]);
  await expect(note(page)).not.toContainText('前の内容は残っていません');
  await fits(page);
  await pressReady(page, '合っています');
  await expect(note(page)).toHaveCount(0);
  await expect(page.getByText(`${AGENT} が`)).toHaveCount(0);
  await sent(page);

  const confirmed = await find(KETTLE);
  expect(await call('delete_product', { ...confirmed, name: KETTLE })).toContain('"deleted":true');
  await page.goto('/');
  await expect(row(page, KETTLE)).toHaveCount(0);
  await openDeleted(page);
  await expect(page.getByText(`${AGENT} が消した`)).toBeVisible();
  await fits(page);
  await pressReady(page, `${KETTLE} KT-2 を戻す`);
  await expect(page.getByText('を戻しました')).toBeVisible();
  // 戻すと「消したもの」から行ごと消えるので、まだ送っていない印は一覧で見る
  await tab(page, '一覧').click();
  await expect(row(page, KETTLE)).toBeVisible();
  await sent(page);
  expect((await find(KETTLE)).id).toBe(id);
});

test('エージェントが解約済みにした契約は、「確かめるもの」に出て、確かめるか戻せる', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { recoveryKey } = await signUp(page, 'e2e-368@example.com');
  await tab(page, '一覧').click();
  await startNew(page, '契約');
  await fill(page, { 名前: '架空の回線' });
  await pressReady(page, '保存する');
  await sent(page);
  const { call, find } = await connectAgent(page, request, recoveryKey);
  const change = { ...(await find('架空の回線')), disposedOn: '2026-03-14' };
  expect(await call('update_product', change)).toContain('"updated":true');

  await page.goto('/list');
  const narrow = page.getByRole('button', { name: /^確かめるもの/ });
  await expect(narrow).toHaveText('確かめるもの 1 件');
  await narrow.click();
  const ended = page.getByRole('region', { name: '解約済みの契約' });
  await expect(ended.getByRole('link')).toContainText(`${AGENT} が直した。確かめてください`);
  await fits(page);
  await ended.getByRole('link').click();
  await expect(note(page)).toContainText('解約した日');
  await pressReady(page, '一覧に戻す');
  await expect(note(page)).toHaveCount(0);
  await tab(page, '一覧').click();
  await expect(narrow).toHaveCount(0);
});

test('オフラインで直した所をエージェントも直していたら、名前を見て選ぶ', async ({
  page,
  request,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-184@example.com');
  await add(page, { 製品の名前: KETTLE, 型番: 'KT-1' });
  const { call, find } = await connectAgent(page, request, recoveryKey, { canDelete: true });
  await tab(page, '一覧').click();
  await row(page, KETTLE).click();
  await page.context().setOffline(true);
  await expect(page.getByText('オフラインです')).toBeVisible();
  await pressReady(page, '編集');
  await fill(page, { 型番: 'KT-3', 購入日: '2026-03-14' });
  await pressReady(page, '保存する');
  await expect(title(page, KETTLE)).toBeVisible();
  await call('update_product', { ...(await find(KETTLE)), model: 'KT-2', price: 5000 });
  await page.context().setOffline(false);

  await page.getByRole('link', { name: '残すほうを選ぶ' }).click();
  await expect(page.getByText(`${AGENT} も同じ所を直していました`)).toBeVisible();
  await page.setViewportSize({ width: 320, height: 640 });
  await fits(page);
  await page.getByRole('radio', { name: `KT-2 ${AGENT}` }).check();
  await pressReady(page, 'これを残す');
  await expect(page.locator('.facts')).toContainText('2026年3月14日');
  await expect(page.locator('.facts')).toContainText('5,000円');
  // 選んだ型番は確かめたことになり、見ていない価格だけが残る
  await expect(note(page)).toContainText('購入価格');
  await expect(note(page)).not.toContainText('型番');
  await sent(page);

  // 直している間に、エージェントが消していた
  await page.context().setOffline(true);
  await expect(page.getByText('オフラインです')).toBeVisible();
  await pressReady(page, '編集');
  await fill(page, { メモ: '残したい' });
  await pressReady(page, '保存する');
  await expect(title(page, KETTLE)).toBeVisible();
  await call('delete_product', { ...(await find(KETTLE)), name: KETTLE });
  await page.context().setOffline(false);
  await page.getByRole('link', { name: '残すほうを選ぶ' }).click();
  await expect(page.getByText(`${AGENT} が消していました`)).toBeVisible();
  await page.getByRole('radio', { name: '残す' }).check();
  await button(page, 'これを残す').click();
  await expect(page.getByText('残したい')).toBeVisible();
  await sent(page);
  expect((await find(KETTLE)).id).not.toBe('');
});
