import { EMAIL_CODE, type EmailAddress } from '@torisetsu/domain/identity';
import { hashToken, randomToken } from './encoding.ts';
import type { CodePurpose, IdentityDependencies } from './ports.ts';
import {
  type IssuedSession,
  issueKeyPendingSession,
  issueRegistrationSession,
  type KeyPendingSession,
  type RegistrationSession,
} from './session.ts';

export interface RequestedEmailCode {
  readonly requestId: string;
  /** 申し込んだブラウザの Cookie に置く値 */
  readonly cookie: string;
  /** 応答を返した後に行う送信。送らないときは何もしない */
  readonly deliver: () => Promise<void>;
}

/**
 * コードを申し込む。許可や上限で送らないときも、同じ手順で同じ形の結果を返す。
 * 送ったかどうかで応答や手順を変えないこと。許可の有無が外から分かってしまう。
 *
 * アプリ全体の 1 日の数に達していたら、アドレスによらず、何も書かずに undefined を返す。
 */
export async function requestEmailCode(
  deps: Pick<
    IdentityDependencies,
    'allowlist' | 'anonymousWrites' | 'protector' | 'mailer' | 'emailCodes' | 'now'
  >,
  email: EmailAddress,
  previousCookie: string | undefined,
): Promise<RequestedEmailCode | undefined> {
  const cookie = randomToken();
  const issued = await issueCode(deps, email, {
    purpose: 'login',
    cookieHash: await hashToken(cookie),
    previousCookieHash: await hashToken(previousCookie ?? randomToken()),
    codeHmac: (requestId, code) => deps.protector.codeHmac(requestId, code),
  });
  return issued && { ...issued, cookie };
}

/** コードを作って申し込みを置く。送るかどうかで、手順も結果の形も変えない */
export async function issueCode(
  deps: Pick<
    IdentityDependencies,
    'allowlist' | 'anonymousWrites' | 'protector' | 'mailer' | 'emailCodes' | 'now'
  >,
  email: EmailAddress,
  use: {
    readonly purpose: CodePurpose;
    readonly cookieHash: string;
    /** 置き換える、前の申し込み */
    readonly previousCookieHash: string;
    readonly codeHmac: (requestId: string, code: string) => Promise<string>;
  },
): Promise<Omit<RequestedEmailCode, 'cookie'> | undefined> {
  const now = deps.now();
  if (!(await deps.anonymousWrites.reserve('email-code', now))) return undefined;
  const requestId = crypto.randomUUID();
  const code = randomCode();
  const emailHmac = await deps.protector.lookupHmac(email);
  const codeHmac = await use.codeHmac(requestId, code);

  const sent = await deps.emailCodes.reserveSend(emailHmac, deps.allowlist.includes(email), now);
  await deps.emailCodes.replaceRequest(
    {
      requestId,
      cookieHash: use.cookieHash,
      emailHmac,
      codeHmac: sent ? codeHmac : randomToken(),
      sent,
      expiresAt: now + EMAIL_CODE.lifetime,
    },
    use.previousCookieHash,
  );
  return {
    requestId,
    deliver: async () => {
      if (sent) await deps.mailer.sendCode(email, code, use.purpose);
    },
  };
}

/**
 * コードを確かめ、アカウントがあれば鍵待ち、なければ登録用のセッションを始める。失敗の理由は返さない。
 * 退会したものなど、切り離して残しておく間のアカウントがあれば、登録ではなく、その鍵待ちにする。
 */
export async function verifyEmailCode(
  deps: Pick<
    IdentityDependencies,
    'allowlist' | 'protector' | 'emailCodes' | 'accounts' | 'sessions' | 'now'
  >,
  input: { requestId: string; code: string; cookie: string | undefined },
  previousToken: string | undefined,
): Promise<IssuedSession<RegistrationSession | KeyPendingSession> | undefined> {
  if (input.cookie === undefined) return undefined;
  const now = deps.now();
  const emailHmac = await deps.emailCodes.consumeCode({
    requestId: input.requestId,
    cookieHash: await hashToken(input.cookie),
    codeHmac: await deps.protector.codeHmac(input.requestId, input.code),
    now,
  });
  if (emailHmac === undefined || !(await isAllowed(deps, emailHmac))) return undefined;

  const account = await deps.accounts.findByEmail(emailHmac, now);
  if (account?.disabled) return undefined;
  const issued = account
    ? await issueKeyPendingSession(account.id, 'email-code', now)
    : await issueRegistrationSession(emailHmac, now);
  await deps.sessions.start(
    issued.session,
    previousToken === undefined ? undefined : await hashToken(previousToken),
  );
  return issued;
}

export async function isAllowed(
  { allowlist, protector }: Pick<IdentityDependencies, 'allowlist' | 'protector'>,
  emailHmac: string,
): Promise<boolean> {
  const allowed = await Promise.all(allowlist.map((email) => protector.lookupHmac(email)));
  return allowed.includes(emailHmac);
}

function randomCode(): string {
  const count = 10 ** EMAIL_CODE.digits;
  // 余りで偏らないように、割り切れる範囲の外は引き直す
  const limit = Math.floor(2 ** 32 / count) * count;
  for (;;) {
    const [value = limit] = crypto.getRandomValues(new Uint32Array(1));
    if (value < limit) return String(value % count).padStart(EMAIL_CODE.digits, '0');
  }
}
