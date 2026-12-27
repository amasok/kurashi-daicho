import { DETACHED_LIFETIME, type DetachReason, resetPhase } from '@torisetsu/domain/identity';
import type { Detachment, IdentityDependencies } from './ports.ts';
import type { KeyPendingSession, OpenSession } from './session.ts';

export interface DetachedAccount {
  readonly reason: DetachReason;
  /** 消える日時 */
  readonly deletedAt: number;
}

/** 鍵を開けることを示した人に見せる、切り離しと作り直しの様子 */
export interface AccountStanding {
  readonly detached: DetachedAccount | null;
  /** 作り直す前のアカウントが消える日時。残っていなければ null */
  readonly previousDeletedAt: number | null;
  readonly reset:
    | { readonly state: 'requested' }
    | { readonly state: 'cancelled'; readonly cancelledAt: number }
    | null;
}

export async function accountStanding(
  { accounts, now }: Pick<IdentityDependencies, 'accounts' | 'now'>,
  accountId: string,
): Promise<AccountStanding | undefined> {
  const at = now();
  const record = await accounts.findRecord(accountId, at);
  if (!record) return undefined;
  const { detachment, previousDetachedAt, reset } = record;
  const phase = resetPhase(reset, at);
  return {
    detached: toDetached(detachment),
    previousDeletedAt:
      detachment || previousDetachedAt === null ? null : previousDetachedAt + DETACHED_LIFETIME,
    reset:
      detachment || phase.phase === 'available'
        ? null
        : phase.phase === 'cancelled'
          ? { state: 'cancelled', cancelledAt: phase.cancelledAt }
          : { state: 'requested' },
  };
}

/** 付け戻す前に、メールのコードで入り直してもらうか。画面の案内に使う。守るのは、書く文の条件 */
export async function restoreNeedsEmailCode(
  { accounts, now }: Pick<IdentityDependencies, 'accounts' | 'now'>,
  { accountId, emailVerifiedAt }: OpenSession,
): Promise<boolean> {
  if (emailVerifiedAt === null) return true;
  const record = await accounts.findRecord(accountId, now());
  if (!record?.detachment || record.lastDetachedAt === null) return false;
  return emailVerifiedAt <= record.lastDetachedAt;
}

export async function openableAccounts(
  { accounts, now }: Pick<IdentityDependencies, 'accounts' | 'now'>,
  session: KeyPendingSession,
): Promise<{ accountId: string; detached: DetachedAccount | null }[]> {
  const found = await accounts.listOpenable(session, now());
  return found.map(({ id, detachment }) => ({ accountId: id, detached: toDetached(detachment) }));
}

/** 鍵を開く相手を替える。替えられなければ undefined を返す */
export async function selectAccount(
  { ownWrites, sessions, now }: Pick<IdentityDependencies, 'ownWrites' | 'sessions' | 'now'>,
  session: KeyPendingSession,
  accountId: string,
): Promise<KeyPendingSession | undefined> {
  if (session.verifiedBy !== 'email-code') return undefined;
  // もう選んでいるなら、書かない
  if (accountId === session.accountId) return session;
  if (!(await ownWrites.reservePending(session, 'select-account', now()))) return undefined;
  const selected = await sessions.selectAccount(session, accountId, now());
  return selected ? { ...session, accountId } : undefined;
}

function toDetached(detachment: Detachment | null): DetachedAccount | null {
  if (!detachment) return null;
  return {
    reason: detachment.reason,
    deletedAt: detachment.detachedAt + DETACHED_LIFETIME,
  };
}
