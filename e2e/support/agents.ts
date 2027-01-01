// エージェントの代わりに、画面で作った文字列で道具を呼ぶ。名前は架空のもの
import { type APIRequestContext, expect, type Page } from '@playwright/test';
import { press } from './identity.ts';
import { button, tab } from './library.ts';

export const AGENT = '架空のお手伝いさん';
export const note = (page: Page) => page.getByRole('region', { name: 'エージェントが入れた内容' });

type Call = (name: string, input: object) => Promise<string>;

/** 画面でつなぎ、その文字列で道具を呼べるようにする */
export async function connectAgent(
  page: Page,
  request: APIRequestContext,
  recoveryKey: string,
  {
    canAdd = true,
    canDelete = false,
    shared = [],
  }: { canAdd?: boolean; canDelete?: boolean; shared?: readonly string[] } = {},
): Promise<{
  call: Call;
  /** いまの id と version */
  find: (query: string) => Promise<{ id: string; version: number }>;
}> {
  await tab(page, '設定').click();
  await page.getByRole('link', { name: /AI のエージェント/ }).click();
  await press(page, 'エージェントをつなぐ');
  await page.getByLabel('名前').fill(AGENT);
  if (canAdd) await page.getByRole('checkbox', { name: /追加/ }).check();
  if (canDelete) await page.getByRole('checkbox', { name: /削除/ }).check();
  for (const vault of shared) await page.getByRole('checkbox', { name: vault }).check();
  await press(page, '接続用の文字列を作る');
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await button(page, '開く').click();
  const token = await page.getByLabel('接続用の文字列').inputValue();
  const url = await page.getByLabel('接続先').inputValue();
  await press(page, '貼り付けました');
  await page.goto('/');
  const call: Call = async (name, input) => {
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
  return {
    call,
    find: async (query) => {
      const text = await call('find_products', { query });
      const { products } = JSON.parse(text.slice(text.indexOf('\n') + 1)) as {
        products: { id: string; version: number }[];
      };
      const [found] = products;
      if (!found) throw new Error('製品がない');
      return { id: found.id, version: found.version };
    },
  };
}
