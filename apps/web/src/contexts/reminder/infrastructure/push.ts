import type { Permission, PushPort } from '../application/ports.ts';

/** Service Worker が動き出すのを待つ長さ */
const READY_TIMEOUT = 10_000;

interface Encoding {
  readonly encode: (bytes: Uint8Array<ArrayBuffer>) => string;
  readonly decode: (text: string) => Uint8Array<ArrayBuffer>;
}

/** ブラウザの Web Push。iPhone と iPad では、ホーム画面のアプリにだけある */
export function browserPush({ encode, decode }: Encoding): PushPort {
  const permission = (): Permission =>
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
      ? Notification.permission
      : 'unsupported';
  const subscription = async () => {
    if (!('serviceWorker' in navigator)) return null;
    const registration = await navigator.serviceWorker.getRegistration();
    // 古いブラウザには pushManager がない
    if (!registration || !('pushManager' in registration)) return null;
    return registration.pushManager.getSubscription();
  };
  const drop = async () => {
    const found = await subscription();
    if (found && !(await found.unsubscribe())) throw new Error('宛先を捨てられない');
  };
  return {
    permission,
    ask: async () =>
      permission() === 'unsupported' ? 'unsupported' : Notification.requestPermission(),
    async current() {
      const found = await subscription();
      if (!found) return null;
      const key = found.options.applicationServerKey;
      return { endpoint: found.endpoint, publicKey: key && encode(new Uint8Array(key)) };
    },
    async subscribe(publicKey) {
      const { pushManager } = await activeRegistration();
      await drop();
      const { endpoint } = await pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decode(publicKey),
      });
      return { endpoint, publicKey };
    },
    drop,
  };
}

/** `ready` は、登録に失敗していると、いつまでも終わらない */
function activeRegistration(): Promise<ServiceWorkerRegistration> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Service Worker が動いていない'));
    }, READY_TIMEOUT);
    navigator.serviceWorker.ready.then((registration) => {
      clearTimeout(timer);
      resolve(registration);
    }, reject);
  });
}
