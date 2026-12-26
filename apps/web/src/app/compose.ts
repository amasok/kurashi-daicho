import { browserAuthenticator } from '../contexts/identity/infrastructure/authenticator.ts';
import { fromBase64Url } from '../contexts/identity/infrastructure/base64-url.ts';
import { deviceLabel, keepStorage } from '../contexts/identity/infrastructure/browser.ts';
import { deviceStore } from '../contexts/identity/infrastructure/device-store.ts';
import { httpClient } from '../contexts/identity/infrastructure/http.ts';
import { identityApi } from '../contexts/identity/infrastructure/identity-api.ts';
import { browserTabs } from '../contexts/identity/infrastructure/tabs.ts';
import { createIdentity, type Identity } from '../contexts/identity/index.ts';
import { listVaultKeyWraps } from '../contexts/vault/infrastructure/vault-api.ts';

const WAKE_INTERVAL = 60_000;

/** ポートに実装をつなぐ */
export function startIdentity(): Identity {
  const http = httpClient();
  const identity = createIdentity({
    api: identityApi(http, {
      vaultKeyWraps: () => listVaultKeyWraps(http.get, fromBase64Url),
      deviceLabel: deviceLabel(),
    }),
    store: deviceStore(),
    authenticator: browserAuthenticator(),
    ...browserTabs(),
    keepStorage,
    now: Date.now,
  });

  let wokenAt = Date.now();
  const wake = () => {
    wokenAt = Date.now();
    void identity.wake();
  };
  window.addEventListener('online', wake);
  window.addEventListener('offline', wake);
  document.addEventListener('visibilitychange', () => {
    // 行き来するたびに API を呼ばない
    const due = Date.now() - wokenAt >= WAKE_INTERVAL;
    if (document.visibilityState === 'visible' && due) wake();
  });
  void identity.start();
  return identity;
}
