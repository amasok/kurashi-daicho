import { type Agents, createAgents } from '../contexts/agent/index.ts';
import { agentApi, agentError } from '../contexts/agent/infrastructure/agent-api.ts';
import { browserAuthenticator } from '../contexts/identity/infrastructure/authenticator.ts';
import { fromBase64Url, toBase64Url } from '../contexts/identity/infrastructure/base64-url.ts';
import { deviceLabel, keepStorage } from '../contexts/identity/infrastructure/browser.ts';
import {
  appLockStore,
  deviceStore,
  pushViewStore,
} from '../contexts/identity/infrastructure/device-store.ts';
import { httpClient } from '../contexts/identity/infrastructure/http.ts';
import { identityApi } from '../contexts/identity/infrastructure/identity-api.ts';
import {
  appLockTabs,
  browserTabs,
  leftOpenNote,
} from '../contexts/identity/infrastructure/tabs.ts';
import { createHouseholds, type Households, movedOutEvent } from '../contexts/household/index.ts';
import {
  householdApi,
  householdError,
} from '../contexts/household/infrastructure/household-api.ts';
import {
  type AppLockControl,
  createAppLock,
  createIdentity,
  type Identity,
} from '../contexts/identity/index.ts';
import {
  createLibrary,
  type Library,
  LibraryError,
  type PdfPort,
  PdfRefused,
} from '../contexts/library/index.ts';
import { libraryApi, libraryError } from '../contexts/library/infrastructure/library-api.ts';
import { libraryStore } from '../contexts/library/infrastructure/library-store.ts';
import { createPhotos } from '../contexts/library/infrastructure/photos.ts';
import { libraryTabs } from '../contexts/library/infrastructure/tabs.ts';
import { listVaultKeyWraps } from '../contexts/vault/infrastructure/vault-api.ts';
import {
  createReminder,
  createSignals,
  type Reminder,
  ReminderError,
  type Signals,
} from '../contexts/reminder/index.ts';
import { browserPush } from '../contexts/reminder/infrastructure/push.ts';
import {
  reminderApi,
  reminderError,
  signalsApi,
} from '../contexts/reminder/infrastructure/reminder-api.ts';
import { reminderMemory } from '../contexts/reminder/infrastructure/reminder-memory.ts';
import { reminderTabs, signalsTabs } from '../contexts/reminder/infrastructure/tabs.ts';
import { createRates, type Rates } from '../contexts/rates/index.ts';
import { usdHistory } from '../contexts/rates/infrastructure/history.ts';
import { loadRates, ratesError } from '../contexts/rates/infrastructure/rates-api.ts';
import { ratesMemory } from '../contexts/rates/infrastructure/rates-memory.ts';
import { watchAway } from './app-lock-gate.tsx';
import { followIdentity } from './follow-identity.ts';
import { followRates } from './follow-rates.ts';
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
  appLock: AppLockControl;
  library: Library;
  agents: Agents;
  households: Households;
  reminder: Reminder;
  signals: Signals;
  rates: Rates;
} {
  const http = httpClient();
  const store = libraryStore();
  const vaultKeyWraps = () => listVaultKeyWraps(http.get, fromBase64Url);
  const appLock = createAppLock({
    store: appLockStore(),
    authenticator: browserAuthenticator(),
    keys: () => identity.keys.wraps(),
    tabs: appLockTabs(),
    leftOpen: leftOpenNote(),
    now: Date.now,
    uptime: () => performance.now(),
  });
  // 画面に戻ったときは、ほかの何よりも先に閉じる
  watchAway(appLock);
  const identity = createIdentity({
    api: identityApi(http, {
      vaultKeyWraps,
      deviceLabel: deviceLabel(),
    }),
    store: deviceStore(),
    authenticator: appLock.authenticator,
    ...browserTabs(),
    keepStorage,
    unsentAccounts: async () => (await store.unsent()).map(({ accountId }) => accountId),
    discardUnsent: (accountId, revisions) => store.discard(accountId, revisions),
    connectAgent: (accountId, accountKey, agent) => agents.connect(accountId, accountKey, agent),
    allowAgents: (accountId, accountKey, setting) =>
      agents.allowVault(accountId, accountKey, setting),
    loosenAgent: (accountId, accountKey, id, change) =>
      agents.loosen(accountId, accountKey, id, change),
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
  const pushViews = pushViewStore();
  const signals = createSignals({
    api: signalsApi(httpClient(reminderError)),
    store: pushViews,
    ...signalsTabs(),
    reminders: () => library.sentReminders(),
    recordState: (vaultId, id) => library.recordState(vaultId, id),
    sessionLost: () => void identity.sessionLost(),
    now: Date.now,
  });
  const library = createLibrary({
    signals: {
      accepts: () => signals.accepts().catch(asSendProblem),
      written: signals.written,
      unavailable: signals.unavailable,
    },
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
    store: pushViews,
    ...reminderTabs(),
    settled: library.settled,
    acceptsSignals: signals.accepts,
    remembered: () => identity.withRemembered((accountIds) => Promise.resolve(accountIds)),
    sessionLost: () => void identity.sessionLost(),
    now: Date.now,
  });
  const rates = createRates({
    load: loadRates(httpClient(ratesError)),
    history: usdHistory,
    memory: ratesMemory(),
    now: Date.now,
  });
  followIdentity(identity, library, agents, households);
  followReminder(identity, library, reminder, signals);
  followRates(
    identity,
    rates,
    () => 'serviceWorker' in navigator && navigator.serviceWorker.controller !== null,
  );
  const follow = () => {
    appLock.follow(identity.state());
  };
  identity.subscribe(follow);
  void appLock.start();

  const reconnect = keepReconnecting(identity, () => document.visibilityState === 'visible');

  let wokenAt = Date.now();
  const wake = () => {
    wokenAt = Date.now();
    void identity.wake();
  };
  // 閉じた画面に触っただけの人を、本人が使ったとは数えない
  const use = () => {
    void (appLock.state().phase === 'open' ? identity.used() : identity.lockIfIdle());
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
  const started = identity.start().then(use);
  let { phase } = appLock.state();
  appLock.subscribe(() => {
    const before = phase;
    ({ phase } = appLock.state());
    if (phase === 'open' && before !== 'open') void started.then(use);
  });
  return { identity, appLock, library, agents, households, reminder, signals, rates };
}

/** 合図を使えるかを聞けなかった。合図なしで送ると、黙って鳴らないリマインダーになるので、後で送り直す */
function asSendProblem(error: unknown): never {
  const code = error instanceof ReminderError ? error.code : 'trouble';
  const isKnown =
    code === 'unreachable' || code === 'too-many-requests' || code === 'unauthenticated';
  throw new LibraryError(isKnown ? code : 'trouble');
}
