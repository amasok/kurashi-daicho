// エージェントが説明書か公式サイトの URL を渡した製品を置く。サーバーに外の URL を見に行かせないため、
// 復旧キーから鍵を開き、MCP が書くのと同じ形の記録を直接書く。製品は架空のもの
import type { Page } from '@playwright/test';
import { addedByAgent, type Product } from '../../packages/domain/src/library/index.ts';
import { AGENT } from './agents.ts';
import { putProducts } from './put-products.ts';

export async function putFoundManual(
  page: Page,
  recoveryKey: string,
  { name, url, siteUrl }: { name: string; url?: string; siteUrl?: string },
): Promise<void> {
  const at = Date.now();
  const product: Product = addedByAgent(
    {
      ...{ format: 1, name, warranties: [], documents: [], editedAt: at },
      ...(url !== undefined && {
        manual: { status: 'found', url, documentId: crypto.randomUUID() },
      }),
      ...(siteUrl !== undefined && {
        siteUrl,
        sitePicture: { status: 'found', url: siteUrl, documentId: crypto.randomUUID() },
      }),
    },
    AGENT,
    at,
  );
  await putProducts(page, recoveryKey, [product]);
}
