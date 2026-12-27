import { describe, expect, it, vi } from 'vitest';
import { type InstallBrowser, watchInstall } from '../src/app/install.ts';

const DAY = 24 * 60 * 60 * 1000;
const WEBKIT = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
const IPHONE = `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${WEBKIT}`;
const MAC = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${WEBKIT} Version/26.0 Safari/605.1.15`;
const SAFARI = `${IPHONE} Version/26.0 Mobile/15E148 Safari/604.1`;
const CHROME = 'Mozilla/5.0 (Linux; Android 10; K) Chrome/143.0.0.0 Mobile Safari/537.36';
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0';

function memory(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  } as Storage;
}

function open({
  userAgent = CHROME,
  maxTouchPoints = 5,
  standalone,
  mode = 'browser',
  storage = memory(),
  now = 100 * DAY,
}: {
  userAgent?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
  mode?: string;
  storage?: Storage | null;
  now?: number;
} = {}) {
  const queries = new Map<string, EventTarget & { matches: boolean }>();
  const browser = Object.assign(new EventTarget(), {
    navigator: { userAgent, maxTouchPoints, standalone },
    matchMedia: (query: string) => {
      const matches = query === `(display-mode: ${mode})`;
      const found = Object.assign(new EventTarget(), { matches });
      queries.set(query, found);
      return found;
    },
  });
  Object.defineProperty(browser, 'localStorage', {
    get: () => {
      if (!storage) throw new DOMException('断られた', 'SecurityError');
      return storage;
    },
  });
  const install = watchInstall(browser as unknown as InstallBrowser, () => now);
  return {
    install,
    browser,
    moveToApp: () => {
      const query = queries.get('(display-mode: standalone)');
      if (query) query.matches = true;
      query?.dispatchEvent(new Event('change'));
    },
    /** ブラウザが、インストールできると知らせる */
    offer: (outcome: 'accepted' | 'dismissed' = 'accepted') => {
      const prompt = vi.fn(() => Promise.resolve());
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt,
        userChoice: Promise.resolve({ outcome }),
      });
      browser.dispatchEvent(event);
      return { event, prompt };
    },
  };
}

describe('案内を出すか', () => {
  it.each([
    ['iPhone の Safari', SAFARI, 5, 'home-screen'],
    ['iPhone の Chrome', `${IPHONE} CriOS/143.0 Mobile/15E148 Safari/604.1`, 5, 'home-screen'],
    ['Mac と名乗る iPad', MAC, 5, 'home-screen'],
    ['iPhone の LINE', `${IPHONE} Mobile/15E148 Safari Line/15.0.0`, 5, 'other-app'],
    ['Safari と名乗る、ほかのアプリの中', `${SAFARI} [FBAN/FBIOS;FBAV/500.0]`, 5, 'other-app'],
    ['名前のないアプリの中', `${IPHONE} Mobile/15E148`, 5, 'other-app'],
    ['Mac の Safari', MAC, 0, null],
    ['Firefox', FIREFOX, 0, null],
    ['知らせが来る前の Chrome', CHROME, 5, null],
  ])('%s', (_name, userAgent, maxTouchPoints, way) => {
    const { install } = open({ userAgent, maxTouchPoints });
    expect(install.state()).toEqual({ way, closed: false });
  });

  it('アプリとして開いているときは出さない', () => {
    expect(open({ userAgent: SAFARI, standalone: true }).install.state().way).toBeNull();
    const app = open({ mode: 'standalone' });
    app.offer();
    expect(app.install.state().way).toBeNull();
  });

  it('開いているタブがアプリの窓に移ったら消す', () => {
    const { install, offer, moveToApp } = open();
    offer();
    expect(install.state().way).toBe('prompt');
    moveToApp();
    expect(install.state().way).toBeNull();
  });
});

describe('ブラウザの確認', () => {
  it('知らせを受け取ると出せるようになり、入れ終わったら消す', async () => {
    const { install, browser, offer } = open();
    const listener = vi.fn();
    install.subscribe(listener);
    const { event, prompt } = offer();
    expect(event.defaultPrevented).toBe(true);
    expect(listener).toHaveBeenCalledOnce();
    expect(install.state().way).toBe('prompt');

    await Promise.all([install.prompt(), install.prompt()]);
    expect(prompt).toHaveBeenCalledOnce();
    expect(install.state()).toEqual({ way: null, closed: false });

    offer();
    browser.dispatchEvent(new Event('appinstalled'));
    expect(install.state().way).toBeNull();
  });

  it('断ったら閉じたことにし、次の知らせが来ても入口と一覧には出さない', async () => {
    const { install, offer } = open();
    offer('dismissed');
    await install.prompt();
    offer();
    expect(install.state()).toEqual({ way: 'prompt', closed: true });
  });

  it('確認を出せなくても、閉じたことにしない', async () => {
    const { install, offer } = open();
    offer().prompt.mockRejectedValue(new Error('出せない'));
    await install.prompt();
    expect(install.state()).toEqual({ way: null, closed: false });
  });
});

describe('閉じたこと', () => {
  it('30 日だけ覚える', () => {
    const storage = memory();
    const at = (now: number) => open({ userAgent: SAFARI, storage, now }).install;
    at(100 * DAY).close();
    expect(at(100 * DAY).state()).toEqual({ way: 'home-screen', closed: true });
    expect(at(130 * DAY - 1).state().closed).toBe(true);
    expect(at(130 * DAY).state().closed).toBe(false);
    // 時計が戻った
    expect(at(99 * DAY).state().closed).toBe(false);
  });

  it('端末に置けないブラウザでも、開いている間は閉じる', () => {
    const { install } = open({ userAgent: SAFARI, storage: null });
    expect(install.state().closed).toBe(false);
    install.close();
    expect(install.state().closed).toBe(true);
  });
});
