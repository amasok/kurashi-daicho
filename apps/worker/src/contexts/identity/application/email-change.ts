import type { EmailAddress } from '@torisetsu/domain/identity';
import { issueCode, type RequestedEmailCode } from './email-code.ts';
import { hashToken } from './encoding.ts';
import { changeKeys } from './key-change.ts';
import type { CodeAttempt, IdentityDependencies, Notice } from './ports.ts';
import type { OpenSession } from './session.ts';

// メールアドレスの変更 (docs/stage-2.md)。新しいアドレスに届いたコードと、その場の authKey の
// 両方が要る。もう使われていることは、そのアドレスのコードを入れた人にだけ伝える。

export interface EnteredCode {
  readonly requestId: string;
  readonly code: string;
}

/** 申し込みは、Cookie ではなくセッションに結び付ける。1 つのセッションに 1 つだけ */
const slotOf = (session: OpenSession) => hashToken(`email-change ${session.id}`);

/**
 * 新しいアドレスにコードを送る。許可や上限で送らないときも、同じ手順で同じ形の結果を返す。
 * コードの枠は、ログインのコードと同じものを使う。達していれば 'limited'
 */
export async function requestEmailChange(
  deps: Pick<
    IdentityDependencies,
    'accounts' | 'allowedPeople' | 'anonymousWrites' | 'protector' | 'mailer' | 'emailCodes' | 'now'
  >,
  session: OpenSession,
  email: EmailAddress,
): Promise<Omit<RequestedEmailCode, 'cookie'> | 'limited' | undefined> {
  const { accountId } = session;
  const current = await deps.accounts.findEmail(accountId);
  if (!current) return undefined;
  const slot = await slotOf(session);
  const issued = await issueCode(deps, email, {
    purpose: 'email-change',
    cookieHash: slot,
    previousCookieHash: slot,
    codeHmac: (requestId, code) =>
      deps.protector.changeCodeHmac({ requestId, accountId, currentHmac: current.hmac }, code),
  });
  return issued ?? 'limited';
}

/**
 * - `code-rejected`: 違う・期限切れ・回数超過・送っていない・間に別の変更が済んだ。どれかは返さない
 * - `taken`: アドレスは本人のものだが、アカウントがもうある
 */
export type EmailChangeRefusal = 'code-rejected' | 'taken' | 'proof-rejected';

type CheckDependencies = Pick<
  IdentityDependencies,
  'accounts' | 'allowedPeople' | 'emailCodes' | 'protector' | 'now'
>;

/** 鍵を開いてもらう前に、コードを確かめる。使い捨てにはしない。よければ undefined */
export async function checkEmailChange(
  deps: CheckDependencies,
  session: OpenSession,
  input: EnteredCode,
  alarm: () => void,
): Promise<EmailChangeRefusal | undefined> {
  const checked = await check(deps, session, input, alarm);
  return typeof checked === 'string' ? checked : undefined;
}

/** 切り替える。前のアドレスに送る知らせを返す */
export async function changeEmail(
  deps: CheckDependencies,
  session: OpenSession,
  input: EnteredCode & { email: EmailAddress; authKey: string },
  alarm: () => void,
): Promise<Notice | EmailChangeRefusal> {
  const checked = await check(deps, session, input, alarm);
  if (typeof checked === 'string') return checked;
  const { hmac, allowedBy, attempt, current } = checked;
  if ((await deps.protector.lookupHmac(input.email)) !== hmac) return 'code-rejected';
  const to = {
    ...(await deps.protector.encrypt(input.email, session.accountId)),
    ...{ hmac, allowedBy },
  };
  const notice = await changeKeys(deps, session, input, 'email-changed', (change) =>
    deps.accounts.changeEmail({ from: current.hmac, to, code: attempt }, change),
  );
  if (notice) {
    const { ciphertext, keyVersion } = current;
    return { ...notice, email: { ciphertext, keyVersion } };
  }
  // コードを確かめた後に、ほかの人がそのアドレスで登録した
  return (await deps.accounts.isEmailTaken(hmac, deps.now())) ? 'taken' : 'proof-rejected';
}

async function check(
  deps: CheckDependencies,
  session: OpenSession,
  { requestId, code }: EnteredCode,
  /** 間違いが、運営者に知らせる数に達したときに呼ぶ。ログインのコードと同じに数える */
  alarm: () => void,
) {
  const { accountId } = session;
  const current = await deps.accounts.findEmail(accountId);
  if (!current) return 'proof-rejected';
  const now = deps.now();
  const attempt: CodeAttempt = {
    requestId,
    cookieHash: await slotOf(session),
    codeHmac: await deps.protector.changeCodeHmac(
      { requestId, accountId, currentHmac: current.hmac },
      code,
    ),
    now,
  };
  const { emailHmac: hmac, alarming } = await deps.emailCodes.checkCode(attempt);
  if (alarming) alarm();
  const allowedBy = hmac && (await deps.allowedPeople.find(hmac));
  if (hmac === undefined || !allowedBy) return 'code-rejected';
  if (await deps.accounts.isEmailTaken(hmac, now)) return 'taken';
  return { hmac, allowedBy, attempt, current };
}
