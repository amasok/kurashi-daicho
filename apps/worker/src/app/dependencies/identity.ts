import type { SQL } from 'drizzle-orm';
import { agentsConnected, stopAllAgents } from '../../contexts/agent/infrastructure/token-store.ts';
import { offerNoticed, startWaiting } from '../../contexts/household/infrastructure/takeovers.ts';
import type { IdentityDependencies, Mailer } from '../../contexts/identity/application/ports.ts';
import { accountStore, deviceStore } from '../../contexts/identity/infrastructure/account-store.ts';
import { allowedPeople } from '../../contexts/identity/infrastructure/allowed-people.ts';
import { anonymousWrites } from '../../contexts/identity/infrastructure/anonymous-writes.ts';
import { emailCodeStore } from '../../contexts/identity/infrastructure/email-code-store.ts';
import { emailProtector } from '../../contexts/identity/infrastructure/email-protector.ts';
import { keyPairStore } from '../../contexts/identity/infrastructure/key-pairs.ts';
import {
  cloudflareMailer,
  localMailer,
  resendMailer,
} from '../../contexts/identity/infrastructure/mailer.ts';
import { noticeStore } from '../../contexts/identity/infrastructure/notice-store.ts';
import { ownWrites } from '../../contexts/identity/infrastructure/own-writes.ts';
import { passkeyStore } from '../../contexts/identity/infrastructure/passkey-store.ts';
import { passkeyVerifier } from '../../contexts/identity/infrastructure/passkey-verifier.ts';
import { resetStore } from '../../contexts/identity/infrastructure/reset-store.ts';
import {
  challengeStore,
  sessionStore,
} from '../../contexts/identity/infrastructure/session-store.ts';
import { waitlistStore } from '../../contexts/identity/infrastructure/waitlist.ts';
import {
  removeSubscriptions,
  subscribed,
} from '../../contexts/reminder/infrastructure/reminder-store.ts';
import { removeAgentWraps } from '../../contexts/vault/infrastructure/vault-store.ts';
import {
  readAllowedPeopleLimits,
  readAllowlist,
  readAnonymousWriteLimits,
  readEmailKeys,
  readEmailLimits,
  readKeyChangeLimit,
  readMailProvider,
  readPasskeySettings,
  readWaitlistSettings,
} from '../settings.ts';

function mailer(env: Env, appUrl: string): Mailer {
  if (env.APP_ENV === 'local') return localMailer(appUrl);
  const sender = env.EMAIL_SENDER;
  switch (readMailProvider(env)) {
    case 'resend':
      return resendMailer({ apiKey: env.RESEND_API_KEY, sender, appUrl });
    case 'cloudflare':
      return cloudflareMailer({ binding: env.EMAIL, sender, appUrl });
  }
}

/** identity のポートに実装をつなぐ */
export function identityDependencies(env: Env, now: () => number): IdentityDependencies {
  const { DB } = env;
  const limits = readEmailLimits(env);
  const keyChangesPerDay = readKeyChangeLimit(env);
  const endAgents = (accountId: string, at: number, when: SQL) =>
    stopAllAgents(DB, removeAgentWraps, accountId, at, when);
  const endPushes = (deviceIds: SQL, when: SQL) => removeSubscriptions(DB, deviceIds, when);
  const protector = emailProtector(readEmailKeys(env));
  const passkeys = readPasskeySettings(env);
  const appUrl = `${passkeys.origins[0] ?? ''}/`;
  const { enabled: takesWaiting, ...waitlistLimits } = readWaitlistSettings(env);
  return {
    allowedPeople: allowedPeople(DB, readAllowlist(env), (email) => protector.lookupHmac(email), {
      ...readAllowedPeopleLimits(env),
      waitingRows: waitlistLimits.total,
    }),
    waitlist: takesWaiting ? waitlistStore(DB, waitlistLimits) : null,
    protector,
    mailer: mailer(env, appUrl),
    anonymousWrites: anonymousWrites(DB, readAnonymousWriteLimits(env)),
    emailCodes: emailCodeStore(DB, limits),
    ownWrites: ownWrites(DB, keyChangesPerDay),
    accounts: accountStore(DB, endAgents, endPushes, keyChangesPerDay),
    devices: deviceStore(DB, endPushes),
    sessions: sessionStore(DB, endAgents, endPushes, {
      agents: agentsConnected,
      pushes: subscribed,
    }),
    challenges: challengeStore(DB),
    passkeys: passkeyStore(DB),
    passkeyVerifier: passkeyVerifier(passkeys),
    notices: noticeStore(DB, limits, { offerNoticed, startWaiting }),
    resets: resetStore(DB),
    keyPairs: keyPairStore(DB),
    now,
  };
}
