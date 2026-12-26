import { type EmailAddress, type ResetPhase, resetPhase } from '@torisetsu/domain/identity';
import { newNotice } from './notice.ts';
import type { IdentityDependencies, Notice } from './ports.ts';
import { type NewAccount, prepare, type PreparedRegistration } from './register.ts';
import type { KeyPendingSession } from './session.ts';

// 鍵をすべてなくしたときの作り直し (docs/stage-2.md)。メールだけで申し込めるので、
// 鍵を開ける人が 1 度でも使えば取り消し、確定しても前のアカウントを 30 日残す。

export type ResetStatus =
  | ResetPhase
  /** 切り離したアカウントは、作り直しの対象ではない */
  | { readonly phase: 'not-applicable' }
  /** パスキーだけでは申し込めない */
  | { readonly phase: 'email-code-required' };

export async function resetStatus(
  { accounts, now }: Pick<IdentityDependencies, 'accounts' | 'now'>,
  { accountId, verifiedBy }: KeyPendingSession,
): Promise<ResetStatus> {
  const at = now();
  const record = await accounts.findRecord(accountId, at);
  if (!record || record.detachment) return { phase: 'not-applicable' };
  if (verifiedBy !== 'email-code') return { phase: 'email-code-required' };
  return resetPhase(record.reset, at);
}

/** 申し込む。申し込めたら、本人に送る知らせを返す。これを送れてから、待つ日数を数える */
export async function requestReset(
  deps: Pick<IdentityDependencies, 'accounts' | 'allowlist' | 'protector' | 'resets' | 'now'>,
  session: KeyPendingSession,
): Promise<Notice | undefined> {
  // 許可リストから外れていると知らせを送れず、確定もできない
  if ((await allowedEmail(deps, session.accountId)) === undefined) return undefined;
  const notice = newNotice('reset-requested', session.accountId, deps.now());
  return (await deps.resets.request(session, notice)) ? notice : undefined;
}

/** 前のアカウントを切り離し、新しいアカウントを登録する準備 */
export interface PreparedReset {
  readonly registration: PreparedRegistration<KeyPendingSession>;
  /** 前のアカウントに結ぶ知らせ */
  readonly notice: Notice;
}

/**
 * 確定する準備をする。許可リストから外れていれば undefined を返す。
 * 日数と、取り消されていないことは、書く文の条件で確かめる。
 */
export async function prepareReset(
  deps: Pick<IdentityDependencies, 'accounts' | 'allowlist' | 'protector' | 'now'>,
  session: KeyPendingSession,
  input: NewAccount,
): Promise<PreparedReset | undefined> {
  const email = await allowedEmail(deps, session.accountId);
  if (email === undefined) return undefined;
  const registration = await prepare(deps, session, input, email);
  const notice = newNotice('account-reset', session.accountId, registration.createdAt);
  return { registration, notice };
}

async function allowedEmail(
  {
    accounts,
    allowlist,
    protector,
  }: Pick<IdentityDependencies, 'accounts' | 'allowlist' | 'protector'>,
  accountId: string,
): Promise<EmailAddress | undefined> {
  const encrypted = await accounts.findEmail(accountId);
  const email = encrypted && (await protector.decrypt(encrypted, accountId));
  return email !== undefined && allowlist.includes(email) ? email : undefined;
}
