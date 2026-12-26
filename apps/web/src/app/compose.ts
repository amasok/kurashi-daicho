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
const IDLE_CHECK_INTERVAL = 10 * 60_000;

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
  const use = () => {
    void identity.used();
  };
  window.addEventListener('online', wake);
  window.addEventListener('offline', wake);
  document.addEventListener('visibilitychange', () => {
    // 行き来するたびに API を呼ばない
    const due = Date.now() - wokenAt >= WAKE_INTERVAL;
    if (document.visibilityState !== 'visible') return;
    use();
    if (due) wake();
  });
  for (const type of ['pointerdown', 'keydown']) {
    document.addEventListener(type, use, { capture: true, passive: true });
  }
  setInterval(() => void identity.lockIfIdle(), IDLE_CHECK_INTERVAL);
  // 使わなかった長さは、使ったことを残す前に確かめる
  void identity.start().then(use);
  return identity;
}
