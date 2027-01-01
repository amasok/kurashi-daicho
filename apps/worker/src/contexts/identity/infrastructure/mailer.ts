import {
  DETACHED_LIFETIME,
  EMAIL_CODE,
  type EmailAddress,
  RESET,
} from '@torisetsu/domain/identity';
import type { CodePurpose, Mailer, Notice } from '../application/ports.ts';

const RESEND_URL = 'https://api.resend.com/emails';
/** tools/mail-sink/server.ts。手元の動作確認と画面のテストで、送ったことにしたメールを受け取る */
const LOCAL_SINK_URL = 'http://127.0.0.1:8791/emails';
const TIMEOUT = 10_000;

/** Resend で送る。鍵か差出人がなければ、送らずに失敗する */
export function resendMailer(settings: {
  apiKey: string | undefined;
  sender: string | undefined;
  /** 知らせに書く、アプリの URL */
  appUrl: string;
}): Mailer {
  const send = async (compose: (from: string) => Email, headers: Record<string, string> = {}) => {
    const { apiKey, sender } = settings;
    if (!apiKey || !sender) throw new Error('mailer is not configured');
    await post(RESEND_URL, { ...headers, Authorization: `Bearer ${apiKey}` }, compose(sender));
  };
  return {
    sendCode: (to, code, purpose) => send((from) => codeEmail(from, to, code, purpose)),
    // 送れたのに記録できず、送り直したときも、届くのを 1 通にする
    sendNotice: (to, notice) =>
      send((from) => noticeEmail(from, to, notice, settings.appUrl), {
        'Idempotency-Key': idempotencyKeyOf(notice),
      }),
  };
}

/**
 * 送り直しても変わらない値。引き継ぎの申し出の ID は申し出た人が決めるので、同じ ID の別の申し出を、送り直しと
 * 取り違えさせないように、サーバーの決めた日時も入れる。ほかの ID はサーバーが決めるので、そのまま使う
 */
const idempotencyKeyOf = ({ id, kind, createdAt }: Notice): string =>
  kind === 'takeover-requested' ? `${id}:${String(createdAt)}` : id;

/**
 * Cloudflare Email Sending で送る。binding か差出人がなければ、送らずに失敗する。
 * `Idempotency-Key` にあたるものがないので、送れたのに記録できなかった知らせは、2 通届くことがある
 */
export function cloudflareMailer(settings: {
  binding: SendEmail | undefined;
  sender: string | undefined;
  /** 知らせに書く、アプリの URL */
  appUrl: string;
}): Mailer {
  const send = async (compose: (from: string) => Email) => {
    const { binding, sender } = settings;
    if (!binding || !sender) throw new Error('mailer is not configured');
    try {
      await binding.send(compose(sender));
    } catch {
      // 元のエラーには宛先が入りうるので、渡さない
      throw new Error('mailer refused');
    }
  };
  return {
    sendCode: (to, code, purpose) => send((from) => codeEmail(from, to, code, purpose)),
    sendNotice: (to, notice) => send((from) => noticeEmail(from, to, notice, settings.appUrl)),
  };
}

/** 手元だけで使う。外には送らない */
export function localMailer(appUrl: string): Mailer {
  const sender = 'torisetsu@example.com';
  return {
    sendCode: (to, code, purpose) => post(LOCAL_SINK_URL, {}, codeEmail(sender, to, code, purpose)),
    sendNotice: (to, notice) => post(LOCAL_SINK_URL, {}, noticeEmail(sender, to, notice, appUrl)),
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

function codeEmail(from: string, to: EmailAddress, code: string, purpose: CodePurpose): Email {
  const changing = purpose === 'email-change';
  return {
    from,
    to: [to],
    subject: changing ? 'くらし台帳のメールアドレスを変えるコード' : 'くらし台帳の確認コード',
    text: [
      `確認コード: ${code}`,
      '',
      ...(changing
        ? ['くらし台帳のアカウントのメールアドレスを、このアドレスに変えるためのコードです。']
        : []),
      `${String(EMAIL_CODE.lifetime / 60_000)} 分で使えなくなります。`,
      '心当たりがなければ、何もしなくて大丈夫です。',
    ].join('\n'),
  };
}

const days = (duration: number) => String(duration / (24 * 60 * 60_000));

const dateOf = (time: number) =>
  new Intl.DateTimeFormat('ja-JP', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'Asia/Tokyo',
  }).format(time);

interface NoticeText {
  readonly subject: string;
  readonly text: string | ((createdAt: number, appUrl: string) => string);
  /** 心当たりがないときにすること。ふつうは `CHECK_SETTINGS` */
  readonly unexpected?: string;
}

const CHECK_SETTINGS =
  '心当たりがなければ、アプリを開いて、設定の「ログインと鍵」を確かめてください。';

const NOTICES: Record<Notice['kind'], NoticeText> = {
  'passkey-added': {
    subject: 'くらし台帳にパスキーを追加しました',
    text: 'あなたのアカウントに、新しいパスキーを追加しました。',
  },
  'passkey-removed': {
    subject: 'くらし台帳のパスキーを消しました',
    text: 'あなたのアカウントのパスキーを 1 つ消しました。',
  },
  'recovery-key-replaced': {
    subject: 'くらし台帳の復旧キーを作り直しました',
    text: 'あなたのアカウントの復旧キーを作り直しました。前の復旧キーは、もう使えません。',
  },
  'device-removed': {
    subject: 'くらし台帳から端末を外しました',
    text: 'あなたのアカウントから、覚えた端末を 1 つ外しました。',
  },
  'other-sessions-ended': {
    subject: 'くらし台帳のほかの端末をログアウトしました',
    text: 'あなたのアカウントで、1 つの端末を残して、ほかをすべてログアウトしました。',
  },
  'device-added': {
    subject: 'くらし台帳に新しい端末を覚えました',
    text: 'あなたのアカウントの鍵を新しい端末で開き、その端末を覚えました。',
  },
  'reset-requested': {
    subject: 'くらし台帳の作り直しの申し込みがありました',
    text: [
      '鍵をなくしたときの、アカウントの作り直しの申し込みがありました。',
      `${days(RESET.wait)} 日たってから ${days(RESET.lifetime)} 日たつまでの間に、もう一度メールのコードでログインすると、空の状態から作り直せます。`,
      '',
      '申し込んでいなければ、覚えた端末でアプリを開いてください。ログインが切れていたら、ログインしてください。それで、申し込みを取り消します。',
    ].join('\n'),
  },
  'reset-cancelled': {
    subject: 'くらし台帳の作り直しの申し込みを取り消しました',
    text: `ログインが続いている端末からアカウントが使われたか、鍵が開かれたので、作り直しの申し込みを取り消しました。${days(RESET.blockAfterCancel)} 日の間は、新しい申し込みを受け付けません。`,
  },
  'account-reset': {
    subject: 'くらし台帳のアカウントを作り直しました',
    text: [
      `アカウントを空の状態から作り直しました。前のアカウントは ${days(DETACHED_LIFETIME)} 日後に消えます。`,
      '',
      'それまでは、前の復旧キー・パスキー・覚えた端末のどれかで、前のアカウントを開けます。復旧キーかパスキーがあれば、設定の「ログインと鍵」から元に戻せます。',
    ].join('\n'),
  },
  'agent-connected': {
    subject: 'くらし台帳にエージェントをつなぎました',
    text: 'あなたのアカウントに、AI のエージェントをつなぐ文字列を作りました。これを持つエージェントは、許可した範囲で製品の記録を使えます。止めるには、設定の「AI のエージェント」で「つなぐのをやめる」を押してください。',
  },
  'email-changed': {
    subject: 'くらし台帳のメールアドレスを変えました',
    text: 'あなたのアカウントのメールアドレスを、別のアドレスに変えました。これからは、このアドレスではログインできません。知らせも、新しいアドレスに送ります。',
    unexpected: [
      '心当たりがなければ、だれかがあなたのパスキーか復旧キーを使ったおそれがあります。ログインが続いている端末か、パスキーでアプリを開き、設定の「ログインと鍵」で、次のことをしてください。',
      '1. ほかの端末をすべてログアウトし、知らない端末とパスキーを消す',
      '2. 復旧キーを作り直す',
      '3. メールアドレスを、このアドレスに戻す',
      '',
      'このアドレスで新しく登録しないでください。アドレスを戻せなくなります。アプリを開けないときや、戻せないときは、すぐに運営者に知らせてください。',
    ].join('\n'),
  },
  withdrawn: {
    subject: 'くらし台帳の退会を受け付けました',
    text: (createdAt) =>
      [
        `アカウントを使えなくしました。${dateOf(createdAt + DETACHED_LIFETIME)}を過ぎると、製品、書類、鍵、メールアドレスを完全に消します。消した後は、だれにも戻せません。`,
        '',
        '取り消すには、それまでに、このメールアドレスのコードでログインし、パスキーか復旧キーで鍵を開いてください。',
      ].join('\n'),
    unexpected:
      '心当たりがなければ、すぐにログインして取り消してください。その後、設定の「ログインと鍵」で、知らないパスキーを消し、復旧キーを作り直してください。',
  },
  'withdrawal-cancelled': {
    subject: 'くらし台帳の退会を取り消しました',
    text: 'メールのコードでログインして鍵が開かれたので、退会を取り消しました。製品と書類は、そのまま残っています。ほかの端末では、もう一度ログインして鍵を開いてください。AI のエージェントは、つなぎ直してください。',
  },
  'waitlist-approved': {
    subject: 'くらし台帳を使えるようになりました',
    text: (_createdAt, appUrl) =>
      [
        '待機リストに申し込んでくださり、ありがとうございます。くらし台帳を使えるようになりました。',
        '',
        '次のページを開き、このメールアドレスを入れて、登録してください。',
        appUrl,
      ].join('\n'),
    unexpected: '申し込んだ覚えがなければ、何もしなくて大丈夫です。',
  },
  'agent-blocked': {
    subject: 'くらし台帳のエージェントが、いつもと違う国から使われました',
    text: [
      'AI のエージェントをつなぐ文字列が、いつもと違う国から使われたので、断りました。登録した中身は、何も渡していません。',
      'どのエージェントが、どの国から使われたかは、アプリの設定の「AI のエージェント」で見られます。',
      '',
      '自分で使ったのなら、同じ画面で、その国からも使えるようにできます。',
    ].join('\n'),
    unexpected:
      '心当たりがなければ、文字列が漏れたおそれがあります。設定の「AI のエージェント」で「つなぐのをやめる」を押し、要るなら作り直してください。同じエージェントについてのこの知らせは、7 日に 1 通までです。',
  },
  'code-failures': {
    subject: 'くらし台帳で、確認コードの間違いが続いています',
    text: [
      'ログインなどに使う確認コードの間違いが続いています。だれかが、コードを当てようとしているおそれがあります。',
      `間違いは、回数で止めています。1 つのコードで ${String(EMAIL_CODE.maxFailures)} 回か、1 つのメールアドレスで 1 日に ${String(EMAIL_CODE.maxFailuresPerDay)} 回間違えると、その後は正しいコードでも入れません。`,
    ].join('\n'),
    unexpected: [
      '自分や家族が間違えたのでなければ、次のことをしてください。',
      '1. アプリの設定の「ログインと鍵」で、知らないパスキーと端末がないかを見る。あれば消す',
      '2. 家族にも、同じ画面を見てもらう',
      '3. 知らないものがあり、入られたおそれがあるときだけ、docs/release.md の「アカウントを無効にする」の手順で、そのアカウントを止める',
      '4. 何日も続き、ログインをすべて止めたいときは、docs/release.md のスイッチの一覧にある「ログイン」を切にする。その間は、だれもアプリのサーバーにつながらない',
      '',
      '間違いが続いているだけなら、アカウントを無効にしないでください。間違えられた人が使えなくなるだけで、止まりません。',
      '',
      'この知らせは、1 日に 1 通までです。',
    ].join('\n'),
  },
  'takeover-requested': {
    subject: 'くらし台帳で、オーナーの引き継ぎの申し出がありました',
    text: [
      'あなたが、あとを頼む人に選んだ人が、共有の保管庫のオーナーを引き継ぐことを申し出ました。',
      '',
      '続けて使うときは、30 日のうちにくらし台帳を開いてください。それだけで取りやめになります。ログインが切れていたら、鍵を開くところまで進めてください。',
    ].join('\n'),
    unexpected:
      '任せるつもりがなければ、開いた後に、保管庫の画面で「あとを頼む人」を変えてください。',
  },
  'taken-over': {
    subject: 'くらし台帳で、オーナーが引き継がれました',
    text: 'あなたが、あとを頼む人に選んだ人が、共有の保管庫のオーナーを引き継ぎました。あなたは「編集できる」人として、今までどおり使えます。',
    unexpected:
      'オーナーに戻るには、新しいオーナーに「オーナーを譲る」を頼んでください。自動では戻りません。',
  },
  'account-restored': {
    subject: 'くらし台帳のアカウントを元に戻しました',
    text: `メールアドレスを、作り直す前のアカウントに戻しました。作り直したほうのアカウントは、見ることだけができ、${days(DETACHED_LIFETIME)} 日後に消えます。`,
  },
};

function noticeEmail(
  from: string,
  to: EmailAddress,
  { kind, createdAt }: Notice,
  appUrl: string,
): Email {
  const { subject, text, unexpected = CHECK_SETTINGS } = NOTICES[kind];
  return {
    from,
    to: [to],
    subject,
    text: [
      typeof text === 'string' ? text : text(createdAt, appUrl),
      '',
      `日時: ${dateOf(createdAt)} (日本時間)`,
      '',
      unexpected,
    ].join('\n'),
  };
}
