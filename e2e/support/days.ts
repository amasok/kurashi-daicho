import { expect, type Page } from '@playwright/test';

const DAY = 24 * 60 * 60_000;
// wrangler dev が手元だけに出す API。`wrangler d1 execute` は別のプロセスから書くので、
// 並行しているテストの書き込みが SQLite のロックで失敗することがある
const DATABASE = '/cdn-cgi/explorer/api/d1/database/DB/raw';

/** 作り直しの申し込みを、days 日前に申し込んだことにする。待たずに日数を進めるため */
export async function ageReset(page: Page, accountId: string, days: number): Promise<void> {
  // 引数は文字列しか受け取らない
  const by = String(days * DAY);
  // 知らせを送れた日時は、応答の後に入る
  await expect(async () => {
    const response = await page.request.post(DATABASE, {
      data: {
        sql: 'UPDATE resets SET requested_at = requested_at - CAST(? AS INTEGER), notified_at = notified_at - CAST(? AS INTEGER) WHERE account_id = ? AND notified_at IS NOT NULL',
        params: [by, by, accountId],
      },
    });
    const body = (await response.json()) as { result: { meta: { changes: number } }[] };
    expect(body.result[0]?.meta.changes).toBe(1);
  }).toPass();
}

/** 引き継ぎの申し出を、days 日前に申し出て、知らせも送れたことにする */
export async function ageTakeover(page: Page, vaultId: string, days: number): Promise<void> {
  const by = String(days * DAY);
  // 替えられる日は、知らせを送れた後に入る
  await expect(async () => {
    const response = await page.request.post(DATABASE, {
      data: {
        sql: 'UPDATE households SET takeover_at = takeover_at - CAST(? AS INTEGER), takeover_ready_at = takeover_ready_at - CAST(? AS INTEGER) WHERE vault_id = ? AND takeover_id IS NOT NULL AND takeover_ready_at IS NOT NULL',
        params: [by, by, vaultId],
      },
    });
    const body = (await response.json()) as { result: { meta: { changes: number } }[] };
    expect(body.result[0]?.meta.changes).toBe(1);
  }).toPass();
}
