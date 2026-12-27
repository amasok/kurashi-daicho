import type { SQL } from 'drizzle-orm';
import type { AgentDependencies, McpDependencies } from '../contexts/agent/application/ports.ts';
import {
  agentOpen,
  agentSessionStore,
  agentWriting,
} from '../contexts/agent/infrastructure/session-store.ts';
import { agentTokenStore, stopAllAgents } from '../contexts/agent/infrastructure/token-store.ts';
import type { HouseholdDependencies } from '../contexts/household/application/ports.ts';
import { memberOf } from '../contexts/household/infrastructure/conditions.ts';
import { householdStore } from '../contexts/household/infrastructure/household-store.ts';
import { inviteStore } from '../contexts/household/infrastructure/invite-store.ts';
import type { IdentityDependencies } from '../contexts/identity/application/ports.ts';
import {
  accountAttached,
  authKeyMatches,
  sessionConditions,
} from '../contexts/identity/infrastructure/account-conditions.ts';
import { accountStore, deviceStore } from '../contexts/identity/infrastructure/account-store.ts';
import { anonymousWrites } from '../contexts/identity/infrastructure/anonymous-writes.ts';
import { emailCodeStore } from '../contexts/identity/infrastructure/email-code-store.ts';
import { emailProtector } from '../contexts/identity/infrastructure/email-protector.ts';
import {
  addKeyPair,
  keyPairStore,
  keyPairUsable,
} from '../contexts/identity/infrastructure/key-pairs.ts';
import { localMailer, resendMailer } from '../contexts/identity/infrastructure/mailer.ts';
import { noticeStore } from '../contexts/identity/infrastructure/notice-store.ts';
import { passkeyStore } from '../contexts/identity/infrastructure/passkey-store.ts';
import { passkeyVerifier } from '../contexts/identity/infrastructure/passkey-verifier.ts';
import { resetStore } from '../contexts/identity/infrastructure/reset-store.ts';
import { challengeStore, sessionStore } from '../contexts/identity/infrastructure/session-store.ts';
import type { LibraryDependencies } from '../contexts/library/application/ports.ts';
import { fileStore } from '../contexts/library/infrastructure/file-store.ts';
import { manualFetchCounter } from '../contexts/library/infrastructure/manual-fetches.ts';
import { manualSource } from '../contexts/library/infrastructure/manual-source.ts';
import { outside } from '../contexts/library/infrastructure/outside.ts';
import { productStore } from '../contexts/library/infrastructure/product-store.ts';
import { productAdder } from '../contexts/library/infrastructure/product-adder.ts';
import { productEditor } from '../contexts/library/infrastructure/product-editor.ts';
import { productReader } from '../contexts/library/infrastructure/product-reader.ts';
import { fileBucket } from '../contexts/library/infrastructure/r2.ts';
import { siteSource } from '../contexts/library/infrastructure/site-source.ts';
import { keyChange } from '../contexts/identity/infrastructure/key-change.ts';
import {
  addAgentWrap,
  addHouseholdVault,
  addMemberWrap,
  agentWrapHeld,
  agentWrapOf,
  keyVersionOf,
  keyWrapOf,
  personalVaultOpenable,
  removeAgentWraps,
  replaceMemberWrap,
  vaultExists,
  vaultOpenable,
} from '../contexts/vault/infrastructure/vault-store.ts';
import {
  readAgentCallLimits,
  readAgentSettings,
  readAgentWriteLimits,
  readAllowlist,
  readAnonymousWriteLimits,
  readEmailKeys,
  readEmailLimits,
  readFileSettings,
  readHouseholdSettings,
  readLibrarySettings,
  readManualLimit,
  readOwnDomains,
  readPasskeySettings,
} from './settings.ts';

/** identity のポートに実装をつなぐ */
export function identityDependencies(env: Env, now: () => number): IdentityDependencies {
  const { DB, APP_ENV, RESEND_API_KEY, EMAIL_SENDER } = env;
  const limits = readEmailLimits(env);
  const endAgents = (accountId: string, at: number, when: SQL) =>
    stopAllAgents(DB, removeAgentWraps, accountId, at, when);
  return {
    allowlist: readAllowlist(env),
    protector: emailProtector(readEmailKeys(env)),
    mailer:
      APP_ENV === 'local'
        ? localMailer()
        : resendMailer({ apiKey: RESEND_API_KEY, sender: EMAIL_SENDER }),
    anonymousWrites: anonymousWrites(DB, readAnonymousWriteLimits(env)),
    emailCodes: emailCodeStore(DB, limits),
    accounts: accountStore(DB, endAgents),
    devices: deviceStore(DB),
    sessions: sessionStore(DB, endAgents),
    challenges: challengeStore(DB),
    passkeys: passkeyStore(DB),
    passkeyVerifier: passkeyVerifier(readPasskeySettings(env)),
    notices: noticeStore(DB, limits),
    resets: resetStore(DB),
    keyPairs: keyPairStore(DB),
    now,
  };
}

/** library のポートに実装をつなぐ。だれが保管庫を開けるかの条件は、identity・vault・household が組み立てる */
export function libraryDependencies(env: Env, now: () => number): LibraryDependencies {
  const { generation, writesPerDay } = readLibrarySettings(env);
  const access = { ...sessionConditions, vaultOpenable: vaultOpenable(memberOf) };
  const { creatable } = readAgentSettings(env);
  const visits = outside(readOwnDomains(env));
  return {
    // エージェントが渡した URL しか取りに行かないので、つなぐ機能と一緒に止める
    manuals: creatable ? manualSource(visits) : null,
    // 人が入れた公式サイトにも行くので、エージェントとは関わりなく使える
    site: siteSource(visits),
    fetches: manualFetchCounter(env.DB, access, readManualLimit(env)),
    products: productStore(env.DB, access, writesPerDay),
    files: fileStore(env.DB, access, fileBucket(env), readFileSettings(env)),
    generation,
    now,
  };
}

/** agent のポートに実装をつなぐ。identity と vault の表に書く文は、それぞれが組み立てる */
export function agentDependencies(env: Env, now: () => number): AgentDependencies {
  const { creatable, createsPerDay } = readAgentSettings(env);
  const access = {
    ...sessionConditions,
    authKeyMatches,
    keyChange,
    personalVaultOpenable,
    addAgentWrap,
    agentWrapHeld,
    removeAgentWraps,
  };
  return { tokens: agentTokenStore(env.DB, access, createsPerDay), creatable, now };
}

/** household のポートに実装をつなぐ。identity と vault の表に書く文は、それぞれが組み立てる */
export function householdDependencies(env: Env, now: () => number): HouseholdDependencies {
  const { enabled, weightPerDay } = readHouseholdSettings(env);
  const access = {
    ...sessionConditions,
    accountAttached,
    authKeyMatches,
    keyPairUsable,
    addKeyPair,
    vaultExists,
    keyVersionOf,
    keyWrapOf,
    addHouseholdVault,
    addMemberWrap,
    replaceMemberWrap,
  };
  return {
    households: householdStore(env.DB, access, weightPerDay),
    invites: inviteStore(env.DB, access, weightPerDay),
    enabled,
    now,
  };
}

/**
 * エージェントからの要求で使うもの。製品は library の道で読み書きし、だれができるかの条件だけを、
 * セッションからトークンに差し替える。R2 は渡さない
 */
export function mcpDependencies(env: Env, now: () => number): McpDependencies {
  // トークンの保管庫は、自分だけのものに限る
  const vaultOpenable = personalVaultOpenable;
  const standing = { accountAttached, vaultOpenable, agentWrapOf };
  const { writesPerDay } = readLibrarySettings(env);
  const source = manualSource(outside(readOwnDomains(env)));
  const writing = agentWriting(env.DB, standing, readAgentWriteLimits(env));
  return {
    sessions: agentSessionStore(env.DB, standing, readAgentCallLimits(env)),
    products: productReader(env.DB, agentOpen(standing)),
    adder: productAdder(env.DB, { ...writing('add'), vaultOpenable }, writesPerDay),
    editor: productEditor(
      env.DB,
      (action) => ({ ...writing(action), vaultOpenable }),
      writesPerDay,
    ),
    manuals: { check: async (url) => (await source.check(url))?.reason ?? null },
    now,
  };
}
