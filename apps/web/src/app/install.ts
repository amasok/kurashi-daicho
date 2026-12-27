import { deviceLabel } from '../contexts/identity/infrastructure/browser.ts';

const CLOSED_KEY = 'torisetsu-install-closed-at';
const CLOSED_FOR_MS = 30 * 24 * 60 * 60 * 1000;
const APP_MODES = ['standalone', 'minimal-ui', 'window-controls-overlay'];

/**
 * - `prompt`: ブラウザが、インストールの確認を出せる
 * - `home-screen`: iPhone か iPad。人が「ホーム画面に追加」を選ぶ
 * - `other-app`: iPhone か iPad の、ほかのアプリの中。先に Safari で開く
 */
export type InstallWay = 'prompt' | 'home-screen' | 'other-app';

export interface InstallState {
  /** もうアプリとして開いているか、入れられないブラウザなら null */
  readonly way: InstallWay | null;
  /** 最近、案内を閉じた */
  readonly closed: boolean;
}

export interface Install {
  subscribe: (listener: () => void) => () => void;
  state: () => InstallState;
  /** ブラウザの確認を出す。断ったら、案内を閉じたものとして扱う */
  prompt: () => Promise<void>;
  close: () => void;
}

/** Chromium だけにあり、TypeScript の型にはない */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<unknown>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallBrowser = Pick<
  Window,
  'addEventListener' | 'matchMedia' | 'navigator' | 'localStorage'
>;

/** インストールできるかを見張る。ブラウザの知らせを逃さないように、起動してすぐに呼ぶ */
export function watchInstall(browser: InstallBrowser = window, now = Date.now): Install {
  const listeners = new Set<() => void>();
  const modes = APP_MODES.map((mode) => browser.matchMedia(`(display-mode: ${mode})`));
  let waiting: InstallPromptEvent | null = null;
  let closed = wasClosed(browser, now());

  const read = (): InstallState => {
    const inApp =
      modes.some(({ matches }) => matches) ||
      // iPhone と iPad の、ホーム画面のアプリ
      (browser.navigator as { standalone?: boolean }).standalone === true;
    return { way: inApp ? null : waiting ? 'prompt' : appleWay(browser.navigator), closed };
  };
  let state = read();
  const update = () => {
    state = read();
    for (const listener of listeners) listener();
  };
  const close = () => {
    closed = true;
    try {
      browser.localStorage.setItem(CLOSED_KEY, String(now()));
    } catch {
      // 端末に置けなくても、開いている間は閉じておく
    }
    update();
  };

  browser.addEventListener('beforeinstallprompt', (event) => {
    // ブラウザが自分で出す案内は止め、こちらのボタンから出す
    event.preventDefault();
    waiting = event as InstallPromptEvent;
    update();
  });
  browser.addEventListener('appinstalled', () => {
    waiting = null;
    update();
  });
  // 開いているタブが、そのままアプリの窓に移ることがある
  for (const mode of modes) mode.addEventListener('change', update);

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => state,
    prompt: async () => {
      const event = waiting;
      if (!event) return;
      // 同じ知らせからは、1 度しか出せない
      waiting = null;
      try {
        await event.prompt();
        if ((await event.userChoice).outcome === 'dismissed') close();
      } catch {
        // 出せなければ、次の知らせを待つ
      } finally {
        update();
      }
    },
    close,
  };
}

function appleWay(navigator: Navigator): InstallWay | null {
  const device = deviceLabel(navigator);
  if (device !== 'iphone' && device !== 'ipad') return null;
  // ブラウザはどれも Safari/ と名乗る。名乗らないものと、名前の分かるものは、ほかのアプリの中
  const { userAgent } = navigator;
  return !userAgent.includes('Safari/') || /\bLine\/|\bFBA[NV]\b|\bInstagram\b/.test(userAgent)
    ? 'other-app'
    : 'home-screen';
}

function wasClosed(browser: InstallBrowser, now: number): boolean {
  try {
    const closedAt = browser.localStorage.getItem(CLOSED_KEY);
    if (closedAt === null) return false;
    const elapsed = now - Number(closedAt);
    // 時計が戻っていたら、いつまでも閉じたままにしない
    return elapsed >= 0 && elapsed < CLOSED_FOR_MS;
  } catch {
    return false;
  }
}
