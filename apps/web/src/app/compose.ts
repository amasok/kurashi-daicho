import { type Agents, createAgents } from '../contexts/agent/index.ts';
import { agentApi, agentError } from '../contexts/agent/infrastructure/agent-api.ts';
import { browserAuthenticator } from '../contexts/identity/infrastructure/authenticator.ts';
import { fromBase64Url, toBase64Url } from '../contexts/identity/infrastructure/base64-url.ts';
import { deviceLabel, keepStorage } from '../contexts/identity/infrastructure/browser.ts';
import { deviceStore } from '../contexts/identity/infrastructure/device-store.ts';
import { httpClient } from '../contexts/identity/infrastructure/http.ts';
import { identityApi } from '../contexts/identity/infrastructure/identity-api.ts';
import { browserTabs } from '../contexts/identity/infrastructure/tabs.ts';
import { createHouseholds, type Households, movedOutEvent } from '../contexts/household/index.ts';
import {
  householdApi,
  householdError,
} from '../contexts/household/infrastructure/household-api.ts';
import { createIdentity, type Identity } from '../contexts/identity/index.ts';
import {
  createLibrary,
  type Library,
  type PdfPort,
  PdfRefused,
} from '../contexts/library/index.ts';
import { libraryApi, libraryError } from '../contexts/library/infrastructure/library-api.ts';
import { libraryStore } from '../contexts/library/infrastructure/library-store.ts';
import { createPhotos } from '../contexts/library/infrastructure/photos.ts';
import { libraryTabs } from '../contexts/library/infrastructure/tabs.ts';
import { listVaultKeyWraps } from '../contexts/vault/infrastructure/vault-api.ts';
import { createReminder, type Reminder } from '../contexts/reminder/index.ts';
import { browserPush } from '../contexts/reminder/infrastructure/push.ts';
import { reminderApi, reminderError } from '../contexts/reminder/infrastructure/reminder-api.ts';
import { reminderMemory } from '../contexts/reminder/infrastructure/reminder-memory.ts';
import { reminderTabs } from '../contexts/reminder/infrastructure/tabs.ts';
import { followIdentity } from './follow-identity.ts';
import { followReminder } from './follow-reminder.ts';
import { keepReconnecting } from './reconnect.ts';
import { countPdfPages, PdfError } from './pdf/pdf-room.ts';

const WAKE_INTERVAL = 60_000;
const IDLE_CHECK_INTERVAL = 10 * 60_000;

/** PDF の中は、鍵のない部屋で読む */
const pdf: PdfPort = {
  countPages: (bytes, signal) =>
    countPdfPages(bytes, signal).catch((error: unknown) => {
      throw error instanceof PdfError ? new PdfRefused(error.problem) : error;
    }),
};

/** ポートに実装をつなぐ */
export function startApp(): {
  identity: Identity;
  library: Library;
  agents: Agents;
  households: Households;
  reminder: Reminder;
} {
  const http = httpClient();
  const store = libraryStore();
  const vaultKeyWraps = () => listVaultKeyWraps(http.get, fromBase64Url);
  const identity = createIdentity({
    api: identityApi(http, {
      vaultKeyWraps,
      deviceLabel: deviceLabel(),
    }),
    store: deviceStore(),
    authenticator: browserAuthenticator(),
    ...browserTabs(),
    keepStorage,
    unsentAccounts: async () => (await store.unsent()).map(({ accountId }) => accountId),
    discardUnsent: (accountId, revisions) => store.discard(accountId, revisions),
    connectAgent: (accountId, accountKey, agent) => agents.connect(accountId, accountKey, agent),
    allowAgents: (accountId, accountKey, setting) =>
      agents.allowVault(accountId, accountKey, setting),
    household: {
      open: (accountId, accountKey, personal) =>
        households.openAlong(accountId, accountKey, personal),
      change: (accountId, accountKey, change) => households.change(accountId, accountKey, change),
    },
    now: Date.now,
  });
  const agents = createAgents({
    api: agentApi(httpClient(agentError), { encode: toBase64Url, decode: fromBase64Url }),
    vaultKeyWraps,
    sharedVaultKeys: (accountId, accountKey, ids) =>
      households.lendKeys(accountId, accountKey, ids),
    asOpened: identity.keys.ask,
    sessionLost: () => void identity.sessionLost(),
  });
  const households = createHouseholds({
    api: householdApi(httpClient(householdError), { encode: toBase64Url, decode: fromBase64Url }),
    asOpened: identity.keys.ask,
    keep: identity.keepHouseholds,
    sessionLost: () => void identity.sessionLost(),
    now: Date.now,
  });
  const library = createLibrary({
    api: libraryApi(httpClient(libraryError), { encode: toBase64Url, decode: fromBase64Url }),
    store,
    photos: createPhotos(),
    pdf,
    withRemembered: identity.withRemembered,
    ...libraryTabs(),
    movedOutEvent,
    keepStorage,
    vaultsEnded: (accountId, ids) => void identity.dropHouseholds(accountId, ids),
    accessChanged: () => void households.refresh(),
    sessionLost: () => void identity.sessionLost(),
    now: Date.now,
  });
  const reminder = createReminder({
    api: reminderApi(httpClient(reminderError)),
    push: browserPush({ encode: toBase64Url, decode: fromBase64Url }),
    memory: reminderMemory(),
    ...reminderTabs(),
    settled: library.settled,
    remembered: () => identity.withRemembered((accountIds) => Promise.resolve(accountIds)),
    sessionLost: () => void identity.sessionLost(),
    now: Date.now,
  });
  followIdentity(identity, library, agents, households);
  followReminder(identity, library, reminder);

  const reconnect = keepReconnecting(identity, () => document.visibilityState === 'visible');

  let wokenAt = Date.now();
  const wake = () => {
    wokenAt = Date.now();
    void identity.wake();
  };
  const use = () => {
    void identity.used();
  };
  window.addEventListener('online', wake);
  window.addEventListener('offline', wake);
  document.addEventListener('visibilitychange', () => {
    // 行き来するたびに API を呼ばない
    const due = Date.now() - wokenAt >= WAKE_INTERVAL;
    if (document.visibilityState !== 'visible') return;
    reminder.recheck();
    use();
    if (!reconnect() && due) wake();
  });
  for (const type of ['pointerdown', 'keydown']) {
    document.addEventListener(type, use, { capture: true, passive: true });
  }
  setInterval(() => void identity.lockIfIdle(), IDLE_CHECK_INTERVAL);
  // 使わなかった長さは、使ったことを残す前に確かめる
  void identity.start().then(use);
  return { identity, library, agents, households, reminder };
}
