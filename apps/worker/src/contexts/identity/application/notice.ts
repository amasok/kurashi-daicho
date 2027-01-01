import { RESET } from '@torisetsu/domain/identity';
import { type IdentityDependencies, type Notice, TAKEOVER_NOTICES } from './ports.ts';

const MINUTE = 60_000;
/** 送り直しをあきらめるまで。作り直しの申し込みは、送れなければ同時に無効になる */
const LIFETIME = RESET.noticeWithin;
/** 応答の後の送信と重ならないように、少し待ってから送り直す */
const RETRY_AFTER = 10 * MINUTE;
/** 枠がなくて送れないものも数えるので、1 日に送れる数より多くする */
const MAX_RETRIES_AT_ONCE = 20;

type NoticeDependencies = Pick<
  IdentityDependencies,
  'accounts' | 'allowedPeople' | 'mailer' | 'notices' | 'now' | 'protector'
>;

export function newNotice(kind: Notice['kind'], accountId: string, now: number): Notice {
  return { id: crypto.randomUUID(), accountId, kind, createdAt: now, expiresAt: now + LIFETIME };
}

/** 知らせを送る。送れなければ DB に残り、resendNotices が送り直す */
export async function sendNotice(
  deps: NoticeDependencies,
  notice: Notice,
  { resending = false } = {},
): Promise<void> {
  const encrypted = notice.email ?? (await deps.accounts.findEmail(notice.accountId));
  const email = encrypted && (await deps.protector.decrypt(encrypted, notice.accountId));
  const emailHmac = email && (await deps.protector.lookupHmac(email));
  // 許可リストから外したアドレスには、引き継ぎのほかの知らせを送らない
  const isAllowed = async (hmac: string) =>
    TAKEOVER_NOTICES.includes(notice.kind) || (await deps.allowedPeople.find(hmac)) !== undefined;
  if (email && emailHmac && (await isAllowed(emailHmac))) {
    if (!(await deps.notices.reserveSend(notice, { emailHmac, resending }, deps.now()))) return;
    await deps.mailer.sendNotice(email, notice);
    return deps.notices.markSent(notice, deps.now());
  }
  await deps.notices.remove(notice.id);
}

/**
 * コードの間違いが続いたことを、運営者に知らせる。運営者がいなければ、何もしない。
 * DB には置かないので、枠がないか送れなければ、送り直さない
 */
export async function alertOperator(deps: NoticeDependencies): Promise<void> {
  const operator = await deps.allowedPeople.findOperator();
  if (operator !== undefined) {
    await sendNotice(deps, newNotice('code-failures', operator, deps.now()));
  }
}

/** @param reportFailure 1 通ずつの失敗。残りは続ける */
export async function resendNotices(
  deps: NoticeDependencies,
  reportFailure: () => void,
): Promise<void> {
  const now = deps.now();
  const unsent = await deps.notices.listUnsent(now - RETRY_AFTER, now, MAX_RETRIES_AT_ONCE);
  for (const notice of unsent) {
    await sendNotice(deps, notice, { resending: true }).catch(reportFailure);
  }
}
