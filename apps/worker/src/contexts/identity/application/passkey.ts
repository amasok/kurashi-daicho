import { issueChallenge } from './challenge.ts';
import { hashToken, toBase64Url } from './encoding.ts';
import { newNotice } from './notice.ts';
import type {
  IdentityDependencies,
  Notice,
  PasskeyAssertion,
  PasskeyAttestation,
  PasskeyCredential,
} from './ports.ts';
import {
  type IssuedSession,
  issueKeyPendingSession,
  type KeyPendingSession,
  type OpenSession,
} from './session.ts';
import { hashOf } from './unlock.ts';

/**
 * 知らないパスキーのときに、代わりに確かめる公開鍵 (P-256 の基点)。署名の確認にかかる時間から、
 * 知っているパスキーかどうかを分からせないため。通っても使わない。
 */
const DECOY: PasskeyCredential = {
  publicKey:
    'pQECAyYgASFYIGsX0fLhLEJH-Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWIlggT-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU',
  signCount: 0,
};

export function issuePasskeyRegistrationChallenge(
  deps: Pick<IdentityDependencies, 'challenges' | 'now'>,
  session: OpenSession,
): Promise<string> {
  return issueChallenge(deps, { purpose: 'passkey-registration', sessionId: session.id });
}

/** パスキーを足す。足せたら、本人に送る知らせを返す */
export async function addPasskey(
  deps: Pick<IdentityDependencies, 'challenges' | 'passkeys' | 'passkeyVerifier' | 'now'>,
  session: OpenSession,
  input: {
    authKey: string;
    challenge: string;
    passkey: PasskeyAttestation;
    label: string;
    keyWrap: string | null;
  },
): Promise<Notice | undefined> {
  const { challenge, passkey } = input;
  const use = { purpose: 'passkey-registration', sessionId: session.id } as const;
  if (!(await deps.challenges.consume(challenge, use, deps.now()))) return undefined;
  const credential = await deps.passkeyVerifier.verifyAttestation(passkey, challenge);
  if (!credential) return undefined;
  const now = deps.now();
  const notice = newNotice('passkey-added', session.accountId, now);
  const added = await deps.passkeys.add(
    { ...credential, id: passkey.id, label: input.label, wrap: input.keyWrap },
    session,
    await hashOf(input.authKey),
    notice,
    now,
  );
  return added ? notice : undefined;
}

/** だれが入るのかはまだ分からないので、だれでも受け取れる */
export function issuePasskeyLoginChallenge(
  deps: Pick<IdentityDependencies, 'challenges' | 'now'>,
): Promise<string> {
  return issueChallenge(deps, { purpose: 'passkey-login' });
}

/** パスキーの署名を確かめ、鍵待ちのセッションを始める。失敗の理由は返さない */
export async function logInWithPasskey(
  deps: Pick<IdentityDependencies, 'challenges' | 'passkeys' | 'passkeyVerifier' | 'now'>,
  { challenge, passkey }: { challenge: string; passkey: PasskeyAssertion },
  previousToken: string | undefined,
): Promise<IssuedSession<KeyPendingSession> | undefined> {
  if (!(await deps.challenges.consume(challenge, { purpose: 'passkey-login' }, deps.now()))) {
    return undefined;
  }
  const found = await deps.passkeys.find(passkey.id);
  const signCount = await deps.passkeyVerifier.verifyAssertion(passkey, challenge, found ?? DECOY);
  if (!found || signCount === undefined) return undefined;
  if (passkey.userHandle !== userHandleOf(found.accountId)) return undefined;

  const issued = await issueKeyPendingSession(found.accountId, deps.now());
  const started = await deps.passkeys.logIn(
    issued.session,
    { id: passkey.id, publicKey: found.publicKey, signCount: found.signCount },
    signCount,
    previousToken === undefined ? undefined : await hashToken(previousToken),
  );
  return started ? issued : undefined;
}

/** 画面がパスキーを作るときに渡す `user.id`。アカウントの ID の文字列をそのまま使う */
function userHandleOf(accountId: string): string {
  return toBase64Url(new TextEncoder().encode(accountId));
}
