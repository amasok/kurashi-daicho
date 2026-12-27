import {
  DETACHED_LIFETIME,
  EMAIL_CODE,
  type EmailAddress,
  RESET,
} from '@torisetsu/domain/identity';
import type { Mailer, Notice } from '../application/ports.ts';

const RESEND_URL = 'https://api.resend.com/emails';
/** tools/mail-sink/server.ts。手元の動作確認と画面のテストで、送ったことにしたメールを受け取る */
const LOCAL_SINK_URL = 'http://127.0.0.1:8791/emails';
const TIMEOUT = 10_000;

/** Resend で送る。鍵か差出人がなければ、送らずに失敗する */
export function resendMailer(settings: {
  apiKey: string | undefined;
  sender: string | undefined;
}): Mailer {
  const send = async (compose: (from: string) => Email, headers: Record<string, string> = {}) => {
    const { apiKey, sender } = settings;
    if (!apiKey || !sender) throw new Error('mailer is not configured');
    await post(RESEND_URL, { ...headers, Authorization: `Bearer ${apiKey}` }, compose(sender));
  };
  return {
    sendCode: (to, code) => send((from) => codeEmail(from, to, code)),
    // 送れたのに記録できず、送り直したときも、届くのを 1 通にする
    sendNotice: (to, notice) =>
      send((from) => noticeEmail(from, to, notice), { 'Idempotency-Key': notice.id }),
  };
}

/** 手元だけで使う。外には送らない */
export function localMailer(): Mailer {
  const sender = 'torisetsu@example.com';
  return {
    sendCode: (to, code) => post(LOCAL_SINK_URL, {}, codeEmail(sender, to, code)),
    sendNotice: (to, notice) => post(LOCAL_SINK_URL, {}, noticeEmail(sender, to, notice)),
  };
}

interface Email {
  readonly from: string;
  readonly to: string[];
  readonly subject: string;
  readonly text: string;
}

async function post(url: string, headers: Record<string, string>, body: Email): Promise<void> {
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

function codeEmail(from: string, to: EmailAddress, code: string): Email {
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

const days = (duration: number) => String(duration / (24 * 60 * 60_000));

const NOTICES: Record<Notice['kind'], { subject: string; text: string }> = {
  'passkey-added': {
    subject: 'トリセツにパスキーを追加しました',
    text: 'あなたのアカウントに、新しいパスキーを追加しました。',
  },
  'passkey-removed': {
    subject: 'トリセツのパスキーを消しました',
    text: 'あなたのアカウントのパスキーを 1 つ消しました。',
  },
  'recovery-key-replaced': {
    subject: 'トリセツの復旧キーを作り直しました',
    text: 'あなたのアカウントの復旧キーを作り直しました。前の復旧キーは、もう使えません。',
  },
  'device-removed': {
    subject: 'トリセツから端末を外しました',
    text: 'あなたのアカウントから、覚えた端末を 1 つ外しました。',
  },
  'other-sessions-ended': {
    subject: 'トリセツのほかの端末をログアウトしました',
    text: 'あなたのアカウントで、1 つの端末を残して、ほかをすべてログアウトしました。',
  },
  'device-added': {
    subject: 'トリセツに新しい端末を覚えました',
    text: 'あなたのアカウントの鍵を新しい端末で開き、その端末を覚えました。',
  },
  'reset-requested': {
    subject: 'トリセツの作り直しの申し込みがありました',
    text: [
      '鍵をなくしたときの、アカウントの作り直しの申し込みがありました。',
      `${days(RESET.wait)} 日たってから ${days(RESET.lifetime)} 日たつまでの間に、もう一度メールのコードでログインすると、空の状態から作り直せます。`,
      '',
      '申し込んでいなければ、覚えた端末でアプリを開いてください。ログインが切れていたら、ログインしてください。それで、申し込みを取り消します。',
    ].join('\n'),
  },
  'reset-cancelled': {
    subject: 'トリセツの作り直しの申し込みを取り消しました',
    text: `ログインが続いている端末からアカウントが使われたか、鍵が開かれたので、作り直しの申し込みを取り消しました。${days(RESET.blockAfterCancel)} 日の間は、新しい申し込みを受け付けません。`,
  },
  'account-reset': {
    subject: 'トリセツのアカウントを作り直しました',
    text: [
      `アカウントを空の状態から作り直しました。前のアカウントは ${days(DETACHED_LIFETIME)} 日後に消えます。`,
      '',
      'それまでは、前の復旧キー・パスキー・覚えた端末のどれかで、前のアカウントを開けます。復旧キーかパスキーがあれば、設定の「ログインと鍵」から元に戻せます。',
    ].join('\n'),
  },
  'agent-connected': {
    subject: 'トリセツにエージェントをつなぎました',
    text: 'あなたのアカウントに、AI のエージェントをつなぐ文字列を作りました。これを持つエージェントは、許可した範囲で製品の記録を使えます。止めるには、設定の「AI のエージェント」で「つなぐのをやめる」を押してください。',
  },
  'account-restored': {
    subject: 'トリセツのアカウントを元に戻しました',
    text: `メールアドレスを、作り直す前のアカウントに戻しました。作り直したほうのアカウントは、見ることだけができ、${days(DETACHED_LIFETIME)} 日後に消えます。`,
  },
};

function noticeEmail(from: string, to: EmailAddress, { kind, createdAt }: Notice): Email {
  const { subject, text } = NOTICES[kind];
  const at = new Intl.DateTimeFormat('ja-JP', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'Asia/Tokyo',
  }).format(createdAt);
  return {
    from,
    to: [to],
    subject,
    text: [
      text,
      '',
      `日時: ${at} (日本時間)`,
      '',
      '心当たりがなければ、アプリを開いて、設定の「ログインと鍵」を確かめてください。',
    ].join('\n'),
  };
}
