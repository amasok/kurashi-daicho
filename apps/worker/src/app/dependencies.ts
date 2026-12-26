import type { IdentityDependencies } from '../contexts/identity/application/ports.ts';
import { accountStore, deviceStore } from '../contexts/identity/infrastructure/account-store.ts';
import { anonymousWrites } from '../contexts/identity/infrastructure/anonymous-writes.ts';
import { emailCodeStore } from '../contexts/identity/infrastructure/email-code-store.ts';
import { emailProtector } from '../contexts/identity/infrastructure/email-protector.ts';
import { localMailer, resendMailer } from '../contexts/identity/infrastructure/mailer.ts';
import { noticeStore } from '../contexts/identity/infrastructure/notice-store.ts';
import { passkeyStore } from '../contexts/identity/infrastructure/passkey-store.ts';
import { passkeyVerifier } from '../contexts/identity/infrastructure/passkey-verifier.ts';
import { resetStore } from '../contexts/identity/infrastructure/reset-store.ts';
import { challengeStore, sessionStore } from '../contexts/identity/infrastructure/session-store.ts';
import {
  readAllowlist,
  readAnonymousWriteLimits,
  readEmailKeys,
  readEmailLimits,
  readPasskeySettings,
} from './settings.ts';

/** identity のポートに実装をつなぐ */
export function identityDependencies(env: Env, now: () => number): IdentityDependencies {
  const { DB, APP_ENV, RESEND_API_KEY, EMAIL_SENDER } = env;
  const limits = readEmailLimits(env);
  return {
    allowlist: readAllowlist(env),
    protector: emailProtector(readEmailKeys(env)),
    mailer:
      APP_ENV === 'local'
        ? localMailer()
        : resendMailer({ apiKey: RESEND_API_KEY, sender: EMAIL_SENDER }),
    anonymousWrites: anonymousWrites(DB, readAnonymousWriteLimits(env)),
    emailCodes: emailCodeStore(DB, limits),
    accounts: accountStore(DB),
    devices: deviceStore(DB),
    sessions: sessionStore(DB),
    challenges: challengeStore(DB),
    passkeys: passkeyStore(DB),
    passkeyVerifier: passkeyVerifier(readPasskeySettings(env)),
    notices: noticeStore(DB, limits),
    resets: resetStore(DB),
    now,
  };
}
