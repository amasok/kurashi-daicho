import { expect } from '@playwright/test';

const SINK = 'http://127.0.0.1:8791/emails';

/**
 * 手元のメールの受け皿 (tools/mail-sink) に、いちばん新しく届いたコードを返す。
 * 使えるアドレスは e2e-1@example.com 〜 e2e-200@example.com。1 つのアドレスに送れるのは
 * 10 分で 3 通までなので、テストごとに違うアドレスを使う。
 */
export async function readEmailCode(email: string, previous?: string): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(async () => {
      const response = await fetch(`${SINK}?to=${encodeURIComponent(email)}`);
      const emails = (await response.json()) as { text: string }[];
      // パスキーを足した知らせも、同じ受け皿に届く
      code = emails.flatMap(({ text }) => /[0-9]{6}/.exec(text)?.[0] ?? []).at(-1);
      return code !== undefined && code !== previous;
    })
    .toBe(true);
  return code ?? '';
}
