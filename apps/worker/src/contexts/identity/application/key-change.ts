import { newNotice } from './notice.ts';
import type {
  IdentityDependencies,
  KeyChange,
  LimitedOutcome,
  Notice,
  NoticeKind,
} from './ports.ts';
import type { OpenSession } from './session.ts';
import { hashOf } from './unlock.ts';

/** その場で示した authKey。合うかどうかは、書く文の条件で確かめる */
interface Proof {
  readonly authKey: string;
}

/**
 * 鍵を変え、変えられたら、本人に送る知らせを返す。
 * @param apply 条件に `change` を入れて書く。書けたかどうかを返す
 */
export async function changeKeys(
  { now }: Pick<IdentityDependencies, 'now'>,
  session: OpenSession,
  { authKey }: Proof,
  kind: NoticeKind,
  apply: (change: KeyChange) => Promise<boolean>,
): Promise<Notice | undefined> {
  const authKeyHash = await hashOf(authKey);
  const at = now();
  const notice = newNotice(kind, session.accountId, at);
  return (await apply({ session, authKeyHash, notice, now: at })) ? notice : undefined;
}

/** 上限のある変更で、変えなかったとき */
export type NotChanged = Exclude<LimitedOutcome, 'changed'>;

/** `changeKeys` と同じで、1 日の回数に上限がある。変えられたら知らせを、変えなければ理由を返す */
async function changeKeysWithinLimit(
  deps: Pick<IdentityDependencies, 'now'>,
  session: OpenSession,
  input: Proof,
  kind: NoticeKind,
  apply: (change: KeyChange) => Promise<LimitedOutcome>,
): Promise<Notice | NotChanged> {
  let outcome: LimitedOutcome = 'refused';
  const notice = await changeKeys(deps, session, input, kind, async (change) => {
    outcome = await apply(change);
    return outcome === 'changed';
  });
  return notice ?? outcome;
}

export function removePasskey(
  deps: Pick<IdentityDependencies, 'passkeys' | 'now'>,
  session: OpenSession,
  input: Proof & { passkeyId: string },
): Promise<Notice | undefined> {
  return changeKeys(deps, session, input, 'passkey-removed', (change) =>
    deps.passkeys.remove(input.passkeyId, change),
  );
}

/** 復旧キーを替える。読んだときの版から変わっていれば、何も変えない */
export function replaceRecoveryKey(
  deps: Pick<IdentityDependencies, 'accounts' | 'now'>,
  session: OpenSession,
  input: Proof & { version: number; wrap: string },
): Promise<Notice | NotChanged> {
  const { version, wrap } = input;
  return changeKeysWithinLimit(deps, session, input, 'recovery-key-replaced', (change) =>
    deps.accounts.replaceRecoveryKey({ version, wrap }, change),
  );
}

export function removeDevice(
  deps: Pick<IdentityDependencies, 'devices' | 'now'>,
  session: OpenSession,
  input: Proof & { deviceId: string },
): Promise<Notice | undefined> {
  return changeKeys(deps, session, input, 'device-removed', (change) =>
    deps.devices.remove(input.deviceId, change),
  );
}

/** 作り直しで切り離されたアカウントに、メールアドレスを付け戻す */
export function restoreAccount(
  deps: Pick<IdentityDependencies, 'accounts' | 'now'>,
  session: OpenSession,
  input: Proof,
): Promise<Notice | undefined> {
  return changeKeys(deps, session, input, 'account-restored', (change) =>
    deps.accounts.restore(change),
  );
}

/** 退会する。30 日の間は、メールのコードで入って鍵を開くと取り消せる */
export function withdraw(
  deps: Pick<IdentityDependencies, 'accounts' | 'now'>,
  session: OpenSession,
  input: Proof,
): Promise<Notice | undefined> {
  return changeKeys(deps, session, input, 'withdrawn', (change) => deps.accounts.withdraw(change));
}

export function endOtherSessions(
  deps: Pick<IdentityDependencies, 'sessions' | 'now'>,
  session: OpenSession,
  input: Proof,
): Promise<Notice | NotChanged> {
  return changeKeysWithinLimit(deps, session, input, 'other-sessions-ended', (change) =>
    deps.sessions.endOthers(change),
  );
}
