// ブラウザの Web Push につなぐところ。使えない・答えない・捨てられないとき。値は架空のもの
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fromBase64Url, toBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import { browserPush } from '../src/contexts/reminder/infrastructure/push.ts';

const push = browserPush({ encode: toBase64Url, decode: fromBase64Url });
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/made-up';

/** 動いている Service Worker と、その宛先 */
const unsubscribe = vi.fn<() => Promise<boolean>>();
const subscribe = vi.fn<(options: PushSubscriptionOptionsInit) => Promise<{ endpoint: string }>>(
  () => Promise.resolve({ endpoint: `${ENDPOINT}-new` }),
);
let held: object | null;
let active: { postMessage: (message: string, ports: MessagePort[]) => void } | null;
let ready: Promise<unknown>;
let registration: object | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  unsubscribe.mockReset().mockResolvedValue(true);
  subscribe.mockClear();
  held = { endpoint: ENDPOINT, options: { applicationServerKey: null }, unsubscribe };
  active = null;
  const pushManager = { getSubscription: () => Promise.resolve(held), subscribe };
  registration = {
    pushManager,
    get active() {
      return active;
    },
  };
  ready = Promise.resolve(registration);
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: () => Promise.resolve(registration),
      get ready() {
        return ready;
      },
    },
  });
  vi.stubGlobal('window', { PushManager: {}, Notification: {} });
  vi.stubGlobal('Notification', {
    permission: 'default',
    requestPermission: () => Promise.resolve('granted'),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ['Service Worker', () => vi.stubGlobal('navigator', {})],
  ['PushManager', () => vi.stubGlobal('window', { Notification: {} })],
  ['Notification', () => vi.stubGlobal('window', { PushManager: {} })],
])('%s がないブラウザでは、許可を求めずに、使えないと答える', async (_, remove) => {
  expect([push.permission(), await push.ask()]).toEqual(['default', 'granted']);
  remove();
  expect([push.permission(), await push.ask()]).toEqual(['unsupported', 'unsupported']);
});

it('宛先がないときと、仕組みがないときは、どちらも例外にせず null にする', async () => {
  held = null;
  expect(await push.current()).toBeNull();
  await expect(push.drop()).resolves.toBeUndefined();
  registration = {};
  expect(await push.current()).toBeNull();
  registration = undefined;
  expect(await push.current()).toBeNull();
  vi.stubGlobal('navigator', {});
  expect(await push.current()).toBeNull();
});

it('宛先を作ったときの公開鍵が分からなければ、null と答える', async () => {
  expect(await push.current()).toEqual({ endpoint: ENDPOINT, publicKey: null });
  held = { endpoint: ENDPOINT, options: { applicationServerKey: Uint8Array.of(4, 5, 6).buffer } };
  expect(await push.current()).toEqual({ endpoint: ENDPOINT, publicKey: 'BAUG' });
});

it('前の宛先を捨ててから、画面に出る通知だけの宛先を作る', async () => {
  expect(await push.subscribe('BAUG')).toEqual({ endpoint: `${ENDPOINT}-new`, publicKey: 'BAUG' });
  expect(vi.getTimerCount()).toBe(0);
  expect(unsubscribe).toHaveBeenCalledBefore(subscribe);
  expect(subscribe).toHaveBeenCalledWith({
    userVisibleOnly: true,
    applicationServerKey: Uint8Array.of(4, 5, 6),
  });
});

// 前の人の宛先が残ったまま、次の人のものとして使わない
it('前の宛先を捨てられなければ、新しく作らずに失敗する', async () => {
  unsubscribe.mockResolvedValue(false);
  await expect(push.drop()).rejects.toThrow('捨てられない');
  await expect(push.subscribe('BAUG')).rejects.toThrow('捨てられない');
  expect(subscribe).not.toHaveBeenCalled();
});

it('Service Worker が動き出さなければ、10 秒でやめる', async () => {
  ready = new Promise(() => undefined);
  const waiting = expect(push.subscribe('BAUG')).rejects.toThrow('動いていない');
  await vi.advanceTimersByTimeAsync(10_000);
  await waiting;
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ['receives-signals', () => push.receivesSignals()],
  ['try-notice', () => push.tryNotice()],
])('%s と頼み、true と答えたときだけ true', async (message, ask) => {
  expect(await ask()).toBe(false);

  const asked = vi.fn();
  const answering = (answer: unknown) => ({
    postMessage: (sent: string, [port]: MessagePort[]) => {
      asked(sent);
      port?.postMessage(answer);
      port?.close();
    },
  });
  active = answering(true);
  expect(await ask()).toBe(true);
  expect(asked).toHaveBeenCalledWith(message);
  for (const answer of [false, 'true', 1, null]) {
    active = answering(answer);
    expect(await ask()).toBe(false);
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('答えない前の版の Service Worker は、3 秒で「できない」とする', async () => {
  const posted = vi.fn();
  active = { postMessage: posted };
  const asking = push.receivesSignals();
  await vi.waitFor(() => {
    expect(posted).toHaveBeenCalled();
  });
  await vi.advanceTimersByTimeAsync(3000);
  expect(await asking).toBe(false);
});
