import { issueAnonymousChallenge, issueChallenge } from './challenge.ts';
import { hashToken, toBase64Url } from './encoding.ts';
import { changeKeys } from './key-change.ts';
import type {
  IdentityDependencies,
  Notice,
  PasskeyAssertion,
  PasskeyAttestation,
} from './ports.ts';
import {
  type IssuedSession,
  issueKeyPendingSession,
  type KeyPendingSession,
  type OpenSession,
} from './session.ts';

/**
 * 知らないパスキーのときに、代わりに確かめる公開鍵 (P-256 の基点)。署名の確認にかかる時間から、
 * 知っているパスキーかどうかを分からせないため。通っても使わない。
 */
const DECOY =
  'pQECAyYgASFYIGsX0fLhLEJH-Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWIlggT-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU';

/** 1 日の数に達していたら、何も書かずに undefined を返す */
export async function issuePasskeyRegistrationChallenge(
  deps: Pick<IdentityDependencies, 'challenges' | 'ownWrites' | 'now'>,
  session: OpenSession,
): Promise<string | undefined> {
  if (!(await deps.ownWrites.reservePasskeyChallenge(session, deps.now()))) return undefined;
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
  const added = { ...credential, id: passkey.id, label: input.label, wrap: input.keyWrap };
  return changeKeys(deps, session, input, 'passkey-added', (change) =>
    deps.passkeys.add(added, change),
  );
}

/** だれが入るのかはまだ分からないので、だれでも受け取れる */
export function issuePasskeyLoginChallenge(
  deps: Pick<IdentityDependencies, 'anonymousWrites' | 'challenges' | 'now'>,
): Promise<string | undefined> {
  return issueAnonymousChallenge(deps, 'passkey-login');
}

/** パスキーの署名を確かめ、鍵待ちのセッションを始める。署名が合った人にだけ、1 日の数に達したことを返す */
export async function logInWithPasskey(
  deps: Pick<
    IdentityDependencies,
    'challenges' | 'ownWrites' | 'passkeys' | 'passkeyVerifier' | 'now'
  >,
  { challenge, passkey }: { challenge: string; passkey: PasskeyAssertion },
  previousToken: string | undefined,
): Promise<IssuedSession<KeyPendingSession> | 'daily-limit' | undefined> {
  if (!(await deps.challenges.consume(challenge, { purpose: 'passkey-login' }, deps.now()))) {
    return undefined;
  }
  const found = await deps.passkeys.find(passkey.id);
  const signCount = await deps.passkeyVerifier.verifyAssertion(
    passkey,
    challenge,
    found?.publicKey ?? DECOY,
  );
  if (!found || signCount === undefined) return undefined;
  if (passkey.userHandle !== userHandleOf(found.accountId)) return undefined;

  const now = deps.now();
  if (!(await deps.ownWrites.reservePasskeyLogin(found.accountId, now))) return 'daily-limit';
  const issued = await issueKeyPendingSession(found.accountId, 'passkey', now);
  const started = await deps.passkeys.logIn(
    issued.session,
    { id: passkey.id, publicKey: found.publicKey },
    signCount,
    previousToken === undefined ? undefined : await hashToken(previousToken),
    now,
  );
  return started ? issued : undefined;
}

/** 画面がパスキーを作るときに渡す `user.id`。アカウントの ID の文字列をそのまま使う */
function userHandleOf(accountId: string): string {
  return toBase64Url(new TextEncoder().encode(accountId));
}
