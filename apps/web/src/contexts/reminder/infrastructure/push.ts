import type { Permission, PushPort } from '../application/ports.ts';

/** Service Worker が動き出すのを待つ長さ */
const READY_TIMEOUT = 10_000;
/** 動いている Service Worker の答えを待つ長さ。1 つ前のものは、答えない */
const ANSWER_TIMEOUT = 3_000;
/** push.js と同じ言葉 */
const ASKS_SIGNALS = 'receives-signals';
const ASKS_TRIAL = 'try-notice';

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
    receivesSignals: () => askWorker(ASKS_SIGNALS),
    tryNotice: () => askWorker(ASKS_TRIAL),
  };
}

/** 動いている Service Worker に頼む。答えがなければ false */
async function askWorker(message: string): Promise<boolean> {
  const active = (await navigator.serviceWorker.getRegistration())?.active;
  if (!active) return false;
  const { port1, port2 } = new MessageChannel();
  return new Promise((resolve) => {
    const answer = (accepts: boolean) => {
      clearTimeout(timer);
      port1.close();
      resolve(accepts);
    };
    const timer = setTimeout(answer, ANSWER_TIMEOUT, false);
    port1.onmessage = ({ data }) => {
      answer(data === true);
    };
    active.postMessage(message, [port2]);
  });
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
