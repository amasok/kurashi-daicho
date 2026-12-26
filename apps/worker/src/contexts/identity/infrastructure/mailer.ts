import { EMAIL_CODE, type EmailAddress } from '@torisetsu/domain/identity';
import type { Mailer } from '../application/ports.ts';

const RESEND_URL = 'https://api.resend.com/emails';
/** tools/mail-sink/server.ts。手元の動作確認と画面のテストで、送ったことにしたメールを受け取る */
const LOCAL_SINK_URL = 'http://127.0.0.1:8791/emails';
const TIMEOUT = 10_000;

/** Resend で送る。鍵か差出人がなければ、送らずに失敗する */
export function resendMailer(settings: {
  apiKey: string | undefined;
  sender: string | undefined;
}): Mailer {
  return {
    async sendCode(to, code) {
      const { apiKey, sender } = settings;
      if (!apiKey || !sender) throw new Error('mailer is not configured');
      await post(RESEND_URL, { Authorization: `Bearer ${apiKey}` }, codeEmail(sender, to, code));
    },
  };
}

/** 手元だけで使う。外には送らない */
export function localMailer(): Mailer {
  return {
    sendCode: (to, code) => post(LOCAL_SINK_URL, {}, codeEmail('torisetsu@example.com', to, code)),
  };
}

async function post(
  url: string,
  headers: Record<string, string>,
  body: ReturnType<typeof codeEmail>,
): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error('mailer refused');
}

function codeEmail(from: string, to: EmailAddress, code: string) {
  return {
    from,
    to: [to],
    subject: 'トリセツの確認コード',
    text: [
      `確認コード: ${code}`,
      '',
      `${String(EMAIL_CODE.lifetime / 60_000)} 分で使えなくなります。`,
      '心当たりがなければ、何もしなくて大丈夫です。',
    ].join('\n'),
  };
}
