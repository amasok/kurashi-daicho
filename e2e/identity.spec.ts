import { expect, test } from '@playwright/test';
import { readEmailCode } from './support/email.ts';

// 画面はまだないので、画面の中から API を呼び、Cookie と Origin が本物のブラウザで通ることを確かめる
test('メールのコードを確かめると、登録用のセッションになる', async ({ page, context }) => {
  const email = 'e2e-1@example.com';
  await page.goto('/');
  const post = (path: string, body: unknown) =>
    page.evaluate(
      async ([url, json]) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: json,
        });
        return { status: response.status, body: (await response.json()) as unknown };
      },
      [path, JSON.stringify(body)] as const,
    );

  const requested = await post('/api/identity/email-codes', { email });
  expect(requested.status).toBe(202);
  const { requestId } = requested.body as { requestId: string };
  const code = await readEmailCode(email);

  const verified = await post('/api/identity/email-codes/verify', { requestId, code });
  expect(verified).toMatchObject({ status: 200, body: { state: 'registration' } });
  const session = await page.evaluate(async () => (await fetch('/api/identity/session')).status);
  expect(session).toBe(200);
  // 画面のコードからは、Cookie が見えない
  expect(await page.evaluate(() => document.cookie)).toBe('');
  expect((await context.cookies()).map(({ name }) => name)).toEqual(['__Host-torisetsu-session']);
});
